import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  Building2,
  Coins,
  Download,
  FileSpreadsheet,
  KeyRound,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Wallet,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Modal,
  PageHeader,
  StatCard,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  apiGet,
  callKernelAction,
  cancelCustodyTransactionApi,
  createCustodyRevenueSourceApi,
  createCustodyWalletApi,
  fetchCustodyRevenueSourcesApi,
  fetchCustodySettlementApi,
  fetchCustodySummaryApi,
  fetchCustodyTransactionsApi,
  fetchCustodyWalletsApi,
  recordCustodyOwnerFinancingApi,
  recordCustodyRevenueApi,
  recordCustodySpendApi,
  recordCustodyTransferApi,
  recoverCustodyAdvanceApi,
  updateCustodyWalletApi,
} from '../lib/api';
import {
  formatDateShort,
  formatEgp,
  parseEgpToPiasters,
  translateError,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AccountingOverviewData,
  AuthUser,
  BootstrapData,
  CustodyRevenueSourceRecord,
  CustodySettlementReportData,
  CustodySummaryData,
  CustodyTransactionRecord,
  CustodyWalletRecord,
  NavRoute,
} from '../lib/types';

type CustodyTabId = 'overview' | 'wallets' | 'spend' | 'revenues' | 'settlement';

function normalizeCustodyTab(raw?: string): CustodyTabId {
  if (raw === 'wallets' || raw === 'spend' || raw === 'revenues' || raw === 'settlement') {
    return raw;
  }
  return 'overview';
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i] ?? 0;
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalXlsxBlob(sheetTitle: string, rows: ReadonlyArray<ReadonlyArray<string | number>>): Blob {
  const enc = new TextEncoder();
  const safeSheetName = sheetTitle.slice(0, 31).replace(/[\\/?*[\]:]/g, ' ').trim() || 'Settlement';

  const sheetXmlRows = rows
    .map((row, rIdx) => {
      const cells = row
        .map((val, cIdx) => {
          const colLetter = String.fromCharCode(65 + cIdx);
          const ref = `${colLetter}${rIdx + 1}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(val ?? ''))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join('');

  const files: Array<{ name: string; content: Uint8Array }> = [
    {
      name: '[Content_Types].xml',
      content: enc.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      ),
    },
    {
      name: '_rels/.rels',
      content: enc.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      content: enc.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          `<sheets><sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
          '</workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: enc.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: enc.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          `<sheetData>${sheetXmlRows}</sheetData>` +
          '</worksheet>',
      ),
    },
  ];

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32Bytes(f.content);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true);
    ldv.setUint16(8, 0, true);
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, f.content.length, true);
    ldv.setUint32(22, f.content.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, f.content.length, true);
    cdv.setUint32(24, f.content.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, f.content);
    centralParts.push(centralHeader);
    offset += localHeader.length + f.content.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => new Uint8Array(u)),
    ...centralParts.map((u) => new Uint8Array(u)),
    new Uint8Array(eocd),
  ];
  return new Blob(blobParts, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function CustodyPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: string) => void;
  onNavigate: (route: NavRoute) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const activeBranchId = props.bootstrap.active_branch_id;
  const tab = normalizeCustodyTab(props.activeTab);

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(today);

  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<CustodySummaryData | null>(null);
  const [wallets, setWallets] = useState<CustodyWalletRecord[]>([]);
  const [revenueSources, setRevenueSources] = useState<CustodyRevenueSourceRecord[]>([]);
  const [transactions, setTransactions] = useState<CustodyTransactionRecord[]>([]);
  const [accountingOverview, setAccountingOverview] = useState<AccountingOverviewData | null>(null);
  const [settlementWalletId, setSettlementWalletId] = useState('');
  const [settlement, setSettlement] = useState<CustodySettlementReportData | null>(null);

  // Wallet creation modal/form state
  const [walletName, setWalletName] = useState('');
  const [walletKind, setWalletKind] = useState<'main_safe' | 'sub_safe' | 'personal_custody'>(
    'personal_custody',
  );
  const [walletHolder, setWalletHolder] = useState('');
  const [walletAllowNegative, setWalletAllowNegative] = useState(true);
  const [walletOpeningEgp, setWalletOpeningEgp] = useState('');
  const [walletOpeningPin, setWalletOpeningPin] = useState('');
  const [walletNotes, setWalletNotes] = useState('');

  // Transfer form state
  const [trFromWalletId, setTrFromWalletId] = useState('');
  const [trToWalletId, setTrToWalletId] = useState('');
  const [trAmountEgp, setTrAmountEgp] = useState('');
  const [trDate, setTrDate] = useState(today);
  const [trDesc, setTrDesc] = useState('');

  // Spend form state (4 modes)
  const [spendWalletId, setSpendWalletId] = useState('');
  const [spendKind, setSpendKind] = useState<
    'expense' | 'fixed_asset' | 'supplier_payment' | 'employee_advance'
  >('expense');
  const [spendAmountEgp, setSpendAmountEgp] = useState('');
  const [spendDate, setSpendDate] = useState(today);
  const [spendTargetAccountId, setSpendTargetAccountId] = useState('');
  const [spendAssetName, setSpendAssetName] = useState('');
  const [spendSupplierId, setSpendSupplierId] = useState('');
  const [spendEmployeeName, setSpendEmployeeName] = useState('');
  const [spendCategory, setSpendCategory] = useState('');
  const [spendSubCategory, setSpendSubCategory] = useState('');
  const [spendRef, setSpendRef] = useState('');
  const [spendDesc, setSpendDesc] = useState('');

  // Advance recovery form
  const [recWalletId, setRecWalletId] = useState('');
  const [recEmployee, setRecEmployee] = useState('');
  const [recAmountEgp, setRecAmountEgp] = useState('');
  const [recDate, setRecDate] = useState(today);

  // Revenue source form
  const [rsName, setRsName] = useState('');
  const [rsKind, setRsKind] = useState<
    'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other'
  >('tickets');
  const [rsSubCat, setRsSubCat] = useState('');

  // Daily revenue form
  const [revSourceId, setRevSourceId] = useState('');
  const [revWalletId, setRevWalletId] = useState('');
  const [revAmountEgp, setRevAmountEgp] = useState('');
  const [revDate, setRevDate] = useState(today);
  const [revMethod, setRevMethod] = useState('cash');
  const [revSubCat, setRevSubCat] = useState('');
  const [revDesc, setRevDesc] = useState('');

  // Owner financing form
  const [ofWalletId, setOfWalletId] = useState('');
  const [ofDirection, setOfDirection] = useState<'in' | 'out'>('in');
  const [ofAmountEgp, setOfAmountEgp] = useState('');
  const [ofDate, setOfDate] = useState(today);
  const [ofOwnerPin, setOfOwnerPin] = useState('');
  const [ofDesc, setOfDesc] = useState('');

  // Reversal-only cancel modal
  const [cancelTarget, setCancelTarget] = useState<CustodyTransactionRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadAll = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [sumRes, walRes, rsRes, txRes, accRes] = await Promise.all([
        fetchCustodySummaryApi({ branch_id: activeBranchId, from_date: fromDate, to_date: toDate }),
        fetchCustodyWalletsApi(activeBranchId, true),
        fetchCustodyRevenueSourcesApi(activeBranchId, true),
        fetchCustodyTransactionsApi({
          branch_id: activeBranchId,
          from_date: fromDate,
          to_date: toDate,
        }),
        apiGet<{ ok: boolean } & AccountingOverviewData>(
          `/api/accounting/overview?branch_id=${encodeURIComponent(activeBranchId)}&from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}`,
        ).catch(() => null),
      ]);
      setSummary(sumRes);
      setWallets(walRes);
      setRevenueSources(rsRes);
      setTransactions(txRes);
      if (accRes?.balances) {
        setAccountingOverview(accRes);
      }

      const activeWallets = walRes.filter((w) => w.is_active);
      if (activeWallets.length > 0) {
        const firstId = activeWallets[0]!.wallet_id;
        setTrFromWalletId((prev) => prev || firstId);
        setTrToWalletId((prev) => prev || (activeWallets[1]?.wallet_id ?? firstId));
        setSpendWalletId((prev) => prev || firstId);
        setRecWalletId((prev) => prev || firstId);
        setRevWalletId((prev) => prev || firstId);
        setOfWalletId((prev) => prev || firstId);
        setSettlementWalletId((prev) => prev || firstId);
      }
      if (rsRes.length > 0) {
        setRevSourceId((prev) => prev || rsRes[0]!.revenue_source_id);
      }
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, fromDate, toDate, lang, props]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadSettlement = useCallback(async (): Promise<void> => {
    if (!settlementWalletId) {
      setSettlement(null);
      return;
    }
    try {
      const data = await fetchCustodySettlementApi({
        wallet_id: settlementWalletId,
        from_date: fromDate,
        to_date: toDate,
      });
      setSettlement(data);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  }, [settlementWalletId, fromDate, toDate, lang, props]);

  useEffect(() => {
    if (tab === 'settlement' && settlementWalletId) {
      void loadSettlement();
    }
  }, [tab, settlementWalletId, loadSettlement]);

  const expenseAccounts = useMemo(() => {
    const bootLeaves = props.bootstrap.accounts.filter((a) => a.is_group !== 1);
    if (bootLeaves.length > 0) {
      return bootLeaves
        .filter((a) => a.account_type === 'expense' || a.code.startsWith('6') || a.code.startsWith('5'))
        .map((a) => ({ account_id: a.id, code: a.code, name: a.name }));
    }
    const accounts = accountingOverview?.balances.accounts ?? [];
    return accounts.filter(
      (a) =>
        (a.account_type === 'expense' || a.code.startsWith('6') || a.code.startsWith('5')) &&
        a.code !== '6000' &&
        a.code !== '5000',
    );
  }, [props.bootstrap.accounts, accountingOverview]);

  const assetAccounts = useMemo(() => {
    const bootLeaves = props.bootstrap.accounts.filter((a) => a.is_group !== 1);
    if (bootLeaves.length > 0) {
      return bootLeaves
        .filter((a) => a.code.startsWith('15'))
        .map((a) => ({ account_id: a.id, code: a.code, name: a.name }));
    }
    const accounts = accountingOverview?.balances.accounts ?? [];
    return accounts.filter((a) => a.code.startsWith('15') && a.code !== '1500');
  }, [props.bootstrap.accounts, accountingOverview]);

  useEffect(() => {
    if (spendKind === 'expense' && expenseAccounts.length > 0 && !spendTargetAccountId) {
      setSpendTargetAccountId(expenseAccounts[0]!.account_id);
    } else if (spendKind === 'fixed_asset' && assetAccounts.length > 0) {
      const stillValid = assetAccounts.some((a) => a.account_id === spendTargetAccountId);
      if (!stillValid) setSpendTargetAccountId(assetAccounts[0]!.account_id);
    }
  }, [spendKind, expenseAccounts, assetAccounts, spendTargetAccountId]);

  useEffect(() => {
    if (!spendSupplierId && props.bootstrap.suppliers[0]) {
      setSpendSupplierId(props.bootstrap.suppliers[0].id);
    }
  }, [props.bootstrap.suppliers, spendSupplierId]);

  const setTab = (next: CustodyTabId): void => {
    if (props.onTabChange) {
      props.onTabChange(next);
    }
  };

  const handleCreateWallet = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!walletName.trim()) {
      props.notify('error', tx('اكتب اسم الخزينة أو العهدة', 'Enter wallet name'));
      return;
    }
    const rawOpen = walletOpeningEgp.trim();
    const openPiasters = rawOpen
      ? rawOpen.startsWith('-')
        ? -parseEgpToPiasters(rawOpen.slice(1))
        : parseEgpToPiasters(rawOpen)
      : 0;
    if (openPiasters !== 0 && props.user.role_code !== 'owner') {
      props.notify(
        'error',
        tx('الرصيد الافتتاحي متاح للمالك فقط', 'Opening balance requires Owner role'),
      );
      return;
    }
    if (openPiasters !== 0 && !walletOpeningPin.trim()) {
      props.notify(
        'error',
        tx('أدخل رمز المالك (Owner PIN) لترحيل الرصيد الافتتاحي', 'Enter Owner PIN for opening balance'),
      );
      return;
    }
    const activeDeviceId =
      props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
      props.bootstrap.devices[0]?.id ??
      'device_srv_br1';
    setSubmitting(true);
    try {
      if (openPiasters !== 0) {
        const pinCheck = await callKernelAction<{ verified?: boolean }>({
          action: 'core.auth.verifyPin',
          payload: {
            user_id: props.user.id,
            pin_code: walletOpeningPin.trim(),
            device_id: activeDeviceId,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        if (pinCheck?.verified !== true) {
          throw new Error('OWNER_PIN_INVALID');
        }
      }
      const created = await createCustodyWalletApi({
        branch_id: activeBranchId,
        name: walletName.trim(),
        wallet_kind: walletKind,
        holder_name: walletHolder.trim() || undefined,
        allow_negative: walletAllowNegative,
        notes: walletNotes.trim() || undefined,
      });
      if (openPiasters !== 0) {
        await callKernelAction({
          action: 'accounting.openingBalance.set',
          payload: {
            branch_id: activeBranchId,
            account_id: created.account_id,
            contra_equity_account_id: 'acc_3010',
            amount_piasters: openPiasters,
            as_of_date: today,
            owner_pin: walletOpeningPin.trim(),
            description: `رصيد افتتاحي ${created.name}`,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
      }
      setWalletName('');
      setWalletHolder('');
      setWalletOpeningEgp('');
      setWalletOpeningPin('');
      setWalletNotes('');
      props.notify('success', tx('تم فتح الخزينة / العهدة', 'Wallet created'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAllowNegative = async (w: CustodyWalletRecord): Promise<void> => {
    try {
      await updateCustodyWalletApi(w.wallet_id, { allow_negative: !w.allow_negative });
      props.notify(
        'success',
        w.allow_negative
          ? tx('تم قفل الصرف بالسالب لهذه العهدة', 'Negative balance locked')
          : tx('تم السماح بالصرف بالسالب', 'Negative balance allowed'),
      );
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const handleRecordTransfer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const amountPiasters = parseEgpToPiasters(trAmountEgp);
    if (!trFromWalletId || !trToWalletId || amountPiasters <= 0) {
      props.notify('error', tx('راجع الخزائن والمبلغ', 'Check wallets and amount'));
      return;
    }
    setSubmitting(true);
    try {
      await recordCustodyTransferApi({
        branch_id: activeBranchId,
        from_wallet_id: trFromWalletId,
        to_wallet_id: trToWalletId,
        amount_piasters: amountPiasters,
        operational_date: trDate,
        description: trDesc.trim() || undefined,
      });
      setTrAmountEgp('');
      setTrDesc('');
      props.notify('success', tx('تم ترحيل التحويل بنجاح', 'Transfer posted'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordSpend = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const amountPiasters = parseEgpToPiasters(spendAmountEgp);
    if (!spendWalletId || amountPiasters <= 0) {
      props.notify('error', tx('راجع العهدة والمبلغ', 'Check wallet and amount'));
      return;
    }
    setSubmitting(true);
    try {
      await recordCustodySpendApi({
        branch_id: activeBranchId,
        wallet_id: spendWalletId,
        spend_kind: spendKind,
        amount_piasters: amountPiasters,
        operational_date: spendDate,
        target_account_id:
          spendKind === 'expense' || spendKind === 'fixed_asset'
            ? spendTargetAccountId
            : undefined,
        asset_name: spendKind === 'fixed_asset' ? spendAssetName.trim() : undefined,
        supplier_id: spendKind === 'supplier_payment' ? spendSupplierId : undefined,
        employee_name: spendKind === 'employee_advance' ? spendEmployeeName.trim() : undefined,
        category_label: spendCategory.trim() || undefined,
        sub_category_label: spendSubCategory.trim() || undefined,
        ref_no: spendRef.trim() || undefined,
        description:
          spendDesc.trim() ||
          spendAssetName.trim() ||
          spendEmployeeName.trim() ||
          spendCategory.trim() ||
          'صرف من العهدة',
      });
      setSpendAmountEgp('');
      setSpendAssetName('');
      setSpendEmployeeName('');
      setSpendRef('');
      setSpendDesc('');
      props.notify('success', tx('تم تسجيل الصرف بالدفتر', 'Spend posted to ledger'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoverAdvance = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const amountPiasters = parseEgpToPiasters(recAmountEgp);
    if (!recWalletId || !recEmployee.trim() || amountPiasters <= 0) {
      props.notify('error', tx('راجع بيانات الاسترداد', 'Check recovery details'));
      return;
    }
    setSubmitting(true);
    try {
      await recoverCustodyAdvanceApi({
        branch_id: activeBranchId,
        wallet_id: recWalletId,
        employee_name: recEmployee.trim(),
        amount_piasters: amountPiasters,
        operational_date: recDate,
      });
      setRecAmountEgp('');
      setRecEmployee('');
      props.notify('success', tx('تم تحصيل السلفة إلى العهدة', 'Advance recovered'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRevenueSource = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!rsName.trim()) {
      props.notify('error', tx('أدخل اسم مصدر الإيراد', 'Enter source name'));
      return;
    }
    setSubmitting(true);
    try {
      await createCustodyRevenueSourceApi({
        branch_id: activeBranchId,
        name: rsName.trim(),
        source_kind: rsKind,
        default_sub_category: rsSubCat.trim() || undefined,
      });
      setRsName('');
      setRsSubCat('');
      props.notify('success', tx('تم إنشاء مصدر الإيراد', 'Revenue source added'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordRevenue = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const amountPiasters = parseEgpToPiasters(revAmountEgp);
    if (!revSourceId || !revWalletId || amountPiasters <= 0) {
      props.notify('error', tx('اختر المصدر والخزينة والمبلغ', 'Select source, wallet, and amount'));
      return;
    }
    setSubmitting(true);
    try {
      await recordCustodyRevenueApi({
        branch_id: activeBranchId,
        revenue_source_id: revSourceId,
        wallet_id: revWalletId,
        amount_piasters: amountPiasters,
        operational_date: revDate,
        payment_method: revMethod,
        sub_category_label: revSubCat.trim() || undefined,
        description: revDesc.trim() || undefined,
      });
      setRevAmountEgp('');
      setRevDesc('');
      props.notify('success', tx('تم تسجيل وتوريد الإيراد', 'Revenue posted'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordOwnerFinancing = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const amountPiasters = parseEgpToPiasters(ofAmountEgp);
    if (!ofWalletId || amountPiasters <= 0 || !ofOwnerPin.trim()) {
      props.notify('error', tx('أدخل المبلغ ورمز المالك (Owner PIN)', 'Enter amount and Owner PIN'));
      return;
    }
    setSubmitting(true);
    try {
      await recordCustodyOwnerFinancingApi({
        branch_id: activeBranchId,
        wallet_id: ofWalletId,
        direction: ofDirection,
        amount_piasters: amountPiasters,
        owner_pin: ofOwnerPin.trim(),
        operational_date: ofDate,
        description: ofDesc.trim() || undefined,
      });
      setOfAmountEgp('');
      setOfOwnerPin('');
      setOfDesc('');
      props.notify('success', tx('تم تسجيل تمويل المالك', 'Owner financing recorded'));
      await loadAll();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async (): Promise<void> => {
    if (!cancelTarget || cancelReason.trim().length < 2) {
      props.notify('error', tx('اكتب سبب الإلغاء', 'Provide a cancellation reason'));
      return;
    }
    setSubmitting(true);
    try {
      await cancelCustodyTransactionApi(cancelTarget.tx_id, cancelReason.trim());
      setCancelTarget(null);
      setCancelReason('');
      props.notify('success', tx('تم عكس الحركة بقيد عكسي آمن', 'Transaction reversed'));
      await loadAll();
      if (tab === 'settlement') await loadSettlement();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setSubmitting(false);
    }
  };

  const exportSettlementCsv = (): void => {
    if (!settlement) return;
    const headers = ['Date', 'Tx #', 'Type', 'Category', 'Subcategory', 'Description', 'Direction', 'Amount (EGP)', 'Running Balance (EGP)'];
    const lines = settlement.ledger_rows.map((r) => [
      r.operational_date,
      r.tx_number,
      r.tx_type,
      r.category_label ?? '',
      r.sub_category_label ?? '',
      r.description,
      r.direction,
      (r.amount_piasters / 100).toFixed(2),
      (r.running_balance_piasters / 100).toFixed(2),
    ]);
    const csvBody = [headers, ...lines]
      .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob([`\uFEFF${csvBody}`], { type: 'text/csv;charset=utf-8;' });
    triggerDownload(blob, `settlement-${settlement.wallet.code}-${fromDate}.csv`);
  };

  const exportSettlementXlsx = (): void => {
    if (!settlement) return;
    const rows: Array<Array<string | number>> = [
      ['تقرير تصفية العهدة / Custody Settlement', settlement.wallet.name, settlement.wallet.code],
      ['الفترة / Period', settlement.from_date, settlement.to_date],
      ['رصيد أول المدة', Number((settlement.opening_balance_piasters / 100).toFixed(2))],
      ['إجمالي الوارد', Number((settlement.total_inflow_piasters / 100).toFixed(2))],
      ['إجمالي المنصرف', Number((settlement.total_outflow_piasters / 100).toFixed(2))],
      ['الرصيد الختامي', Number((settlement.closing_balance_piasters / 100).toFixed(2))],
      ['فرق المطابقة مع الأستاذ العام', Number((settlement.variance_piasters / 100).toFixed(2))],
      [],
      ['التاريخ', 'رقم الحركة', 'النوع', 'التصنيف', 'البند الفرعي', 'البيان', 'الاتجاه', 'المبلغ (ج.م)', 'الرصيد التراكمي (ج.م)'],
      ...settlement.ledger_rows.map((r) => [
        r.operational_date,
        r.tx_number,
        r.tx_type,
        r.category_label ?? '',
        r.sub_category_label ?? '',
        r.description,
        r.direction === 'in' ? 'وارد' : 'منصرف',
        Number((r.amount_piasters / 100).toFixed(2)),
        Number((r.running_balance_piasters / 100).toFixed(2)),
      ]),
    ];
    const blob = buildMinimalXlsxBlob(settlement.wallet.code, rows);
    triggerDownload(blob, `settlement-${settlement.wallet.code}-${fromDate}.xlsx`);
  };

  const txTypeLabel = (kind: CustodyTransactionRecord['tx_type']): string => {
    const map: Record<CustodyTransactionRecord['tx_type'], { ar: string; en: string }> = {
      transfer: { ar: 'تحويل عهدة', en: 'Transfer' },
      expense: { ar: 'مصروف', en: 'Expense' },
      fixed_asset: { ar: 'أصل ثابت', en: 'Fixed Asset' },
      supplier_payment: { ar: 'سداد مورد', en: 'Supplier Pay' },
      employee_advance: { ar: 'سلفة موظف', en: 'Advance' },
      advance_recovery: { ar: 'استرداد سلفة', en: 'Recovery' },
      revenue_collection: { ar: 'توريد إيراد', en: 'Revenue' },
      owner_financing_in: { ar: 'تمويل مالك +', en: 'Owner In' },
      owner_financing_out: { ar: 'رد تمويل -', en: 'Owner Out' },
    };
    return lang === 'en' ? map[kind].en : map[kind].ar;
  };

  const txColumns: DataTableColumn<CustodyTransactionRecord>[] = [
    {
      key: 'date',
      header: tx('التاريخ', 'Date'),
      render: (r) => <span className="tabular-nums">{formatDateShort(r.operational_date)}</span>,
    },
    {
      key: 'num',
      header: tx('رقم الحركة', 'Tx #'),
      render: (r) => <span className="font-mono text-xs">{r.tx_number}</span>,
    },
    {
      key: 'type',
      header: tx('النوع', 'Type'),
      render: (r) => (
        <Badge tone={r.docstatus === 2 ? 'danger' : r.tx_type === 'revenue_collection' ? 'success' : 'neutral'}>
          {txTypeLabel(r.tx_type)}
        </Badge>
      ),
    },
    {
      key: 'wallet',
      header: tx('العهدة / الخزينة', 'Wallet'),
      render: (r) => <span>{r.wallet_name}</span>,
    },
    {
      key: 'desc',
      header: tx('البيان', 'Description'),
      render: (r) => (
        <div className="max-w-[260px]">
          <p className="truncate font-medium text-[var(--ink-primary)]">{r.description}</p>
          {(r.category_label || r.sub_category_label || r.supplier_name || r.employee_name) ? (
            <p className="truncate text-[11px] text-[var(--ink-secondary)]">
              {[r.category_label, r.sub_category_label, r.supplier_name, r.employee_name]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'amount',
      header: tx('المبلغ', 'Amount'),
      align: 'end',
      numeric: true,
      render: (r) => (
        <span className={`font-semibold tabular-nums ${r.docstatus === 2 ? 'line-through opacity-50' : ''}`}>
          {formatEgp(r.amount_piasters, lang)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: tx('إجراء', 'Action'),
      align: 'end',
      render: (r) =>
        r.docstatus === 1 && !r.reversal_of_tx_id ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCancelTarget(r);
              setCancelReason('');
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{tx('عكس', 'Reverse')}</span>
          </Button>
        ) : (
          <Badge tone={r.docstatus === 2 ? 'danger' : 'neutral'}>
            {r.docstatus === 2 ? tx('ملغاة', 'Reversed') : tx('قيد عكسي', 'Reversal')}
          </Badge>
        ),
    },
  ];

  const tabs: Array<{ id: CustodyTabId; label: string }> = [
    { id: 'overview', label: t('custodyTabOverview') },
    { id: 'wallets', label: t('custodyTabWallets') },
    { id: 'spend', label: t('custodyTabSpend') },
    { id: 'revenues', label: t('custodyTabRevenues') },
    { id: 'settlement', label: t('custodyTabSettlement') },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="no-print">
        <PageHeader
          title={t('custodyTitle')}
          subtitle={
            summary
              ? tx(
                  `نهاية اليوم التشغيلي: ${summary.operational_day_cutoff_time} · فرق التوازن: ${formatEgp(summary.trial_balance_variance_piasters, lang)}`,
                  `Operational day cutoff: ${summary.operational_day_cutoff_time} · Trial variance: ${formatEgp(summary.trial_balance_variance_piasters, lang)}`,
                )
              : undefined
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="min-h-[36px] rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 text-xs"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="min-h-[36px] rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 text-xs"
              />
              <Button variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{tx('تحديث', 'Refresh')}</span>
              </Button>
            </div>
          }
        />

        <div className="mt-3 flex flex-wrap gap-1.5 border-b border-[var(--outline-subtle)] pb-2.5">
          {tabs.map((tb) => {
            const active = tab === tb.id;
            return (
              <button
                key={tb.id}
                type="button"
                data-testid={`custody-tab-${tb.id}`}
                onClick={() => setTab(tb.id)}
                className={`min-h-[36px] rounded-[var(--radius-control)] px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)] shadow-[var(--elevation-sm)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]'
                }`}
              >
                {tb.label}
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'overview' && summary ? (
        <div className="space-y-5">
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={tx('إجمالي السيولة', 'Total Liquidity')}
              value={formatEgp(summary.total_liquidity_piasters, lang)}
              hint={tx(
                `خزائن: ${formatEgp(summary.safes_liquidity_piasters, lang)}`,
                `Safes: ${formatEgp(summary.safes_liquidity_piasters, lang)}`,
              )}
              icon={<Wallet className="h-5 w-5" />}
              tone={summary.total_liquidity_piasters >= 0 ? 'info' : 'warning'}
            />
            <StatCard
              label={tx('صافي العهد الشخصية', 'Net Personal Custody')}
              value={formatEgp(summary.custodies_net_piasters, lang)}
              hint={
                summary.custodies_net_piasters < 0
                  ? tx('رصيد دائن مستحق لحامل العهدة', 'Owed to custody holder')
                  : tx('نقدية في عهدة المسؤولين', 'Cash held by custodians')
              }
              icon={<UserCheck className="h-5 w-5" />}
              tone={summary.custodies_net_piasters < 0 ? 'warning' : 'success'}
            />
            <StatCard
              label={tx('صافي التشغيل للفترة', 'Operating Net Profit')}
              value={formatEgp(summary.month_net_operating_profit_piasters, lang)}
              hint={tx(
                `إيراد ${formatEgp(summary.month_revenue_piasters, lang)} - مصروف ${formatEgp(summary.month_opex_piasters, lang)}`,
                `Rev ${formatEgp(summary.month_revenue_piasters, lang)} - OpEx ${formatEgp(summary.month_opex_piasters, lang)}`,
              )}
              icon={
                summary.month_net_operating_profit_piasters >= 0 ? (
                  <TrendingUp className="h-5 w-5" />
                ) : (
                  <TrendingDown className="h-5 w-5" />
                )
              }
              tone={summary.month_net_operating_profit_piasters >= 0 ? 'success' : 'danger'}
            />
            <StatCard
              label={tx('تمويل المالك / جاري الشريك', 'Owner Financing')}
              value={formatEgp(summary.owner_financing_balance_piasters, lang)}
              hint={tx(
                `مستحق للموردين: ${formatEgp(summary.supplier_payable_piasters, lang)}`,
                `Supplier AP: ${formatEgp(summary.supplier_payable_piasters, lang)}`,
              )}
              icon={<KeyRound className="h-5 w-5" />}
              tone="neutral"
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card padded>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('أرصدة الخزائن والعهد', 'Safes & Custody Balances')}
                </h2>
                <Button variant="ghost" size="sm" onClick={() => setTab('wallets')}>
                  <span>{tx('إدارة الخزائن', 'Manage')}</span>
                </Button>
              </div>
              <div className="space-y-2">
                {summary.wallets.map((w) => (
                  <div
                    key={w.wallet_id}
                    className="flex items-center justify-between rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-[var(--ink-primary)]">
                        {w.name}{' '}
                        <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                          ({w.account_code})
                        </span>
                      </p>
                      <p className="text-[11px] text-[var(--ink-secondary)]">
                        {w.holder_name ?? w.wallet_kind}
                      </p>
                    </div>
                    <div className="text-end">
                      <p
                        className={`font-bold tabular-nums ${
                          w.balance_piasters < 0
                            ? 'text-[var(--tone-danger-ink)]'
                            : 'text-[var(--tone-success-ink)]'
                        }`}
                      >
                        {formatEgp(w.balance_piasters, lang)}
                      </p>
                      {w.is_negative_owed_to_holder ? (
                        <Badge tone="warning">{tx('مستحق للمسؤول', 'Owed to holder')}</Badge>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card padded>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('إيرادات الفترة حسب المصدر', 'Period Revenue by Source')}
                </h2>
                <Button variant="ghost" size="sm" onClick={() => setTab('revenues')}>
                  <span>{tx('تسجيل إيراد', 'Record')}</span>
                </Button>
              </div>
              {summary.revenue_by_source.length === 0 ? (
                <p className="text-xs text-[var(--ink-secondary)]">
                  {tx('لا توجد إيرادات غير نقطية مسجلة بعد', 'No custody revenue recorded yet')}
                </p>
              ) : (
                <div className="space-y-2">
                  {summary.revenue_by_source.map((r) => (
                    <div
                      key={r.source_name}
                      className="flex items-center justify-between rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-3 py-2 text-xs"
                    >
                      <span className="font-medium">{r.source_name}</span>
                      <span className="font-bold tabular-nums text-[var(--tone-success-ink)]">
                        {formatEgp(r.amount_piasters, lang)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-[var(--outline-subtle)] pt-3 text-xs">
                <div>
                  <span className="text-[var(--ink-secondary)]">
                    {tx('سلف الموظفين', 'Employee Advances')}:
                  </span>{' '}
                  <strong className="tabular-nums">
                    {formatEgp(summary.employee_advances_balance_piasters, lang)}
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--ink-secondary)]">
                    {tx('الأصول الثابتة', 'Fixed Assets')}:
                  </span>{' '}
                  <strong className="tabular-nums">
                    {formatEgp(summary.fixed_assets_total_piasters, lang)}
                  </strong>
                </div>
              </div>
            </Card>
          </div>

          <Card padded>
            <h2 className="mb-3 text-sm font-bold text-[var(--ink-primary)]">
              {tx('أحدث حركات العهد والخزائن', 'Recent Custody Transactions')}
            </h2>
            <DataTable
              columns={txColumns}
              rows={transactions.slice(0, 25)}
              getRowKey={(r) => r.tx_id}
              emptyTitle={tx('لا توجد حركات', 'No transactions')}
              emptyDescription={tx('ابدأ بفتح عهدة أو تسجيل حركة', 'Open a wallet or post a transaction')}
            />
          </Card>
        </div>
      ) : null}

      {tab === 'wallets' ? (
        <div className="grid gap-5 lg:grid-cols-3">
          <Card padded className="lg:col-span-1">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
              <Plus className="h-4 w-4" />
              <span>{tx('فتح خزينة أو عهدة', 'New Wallet / Safe')}</span>
            </h2>
            <form onSubmit={(e) => void handleCreateWallet(e)} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold">{tx('الاسم', 'Name')}</label>
                <input
                  value={walletName}
                  onChange={(e) => setWalletName(e.target.value)}
                  placeholder={tx('مثال: عهدة التشغيل الرئيسية', 'e.g. Operations Custody')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('النوع', 'Kind')}</label>
                <select
                  value={walletKind}
                  onChange={(e) =>
                    setWalletKind(e.target.value as 'main_safe' | 'sub_safe' | 'personal_custody')
                  }
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  <option value="personal_custody">{tx('عهدة شخصية', 'Personal Custody')}</option>
                  <option value="main_safe">{tx('خزينة رئيسية', 'Main Safe')}</option>
                  <option value="sub_safe">{tx('خزينة فرعية', 'Sub Safe')}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('المسؤول', 'Holder')}</label>
                <input
                  value={walletHolder}
                  onChange={(e) => setWalletHolder(e.target.value)}
                  placeholder={tx('اسم المسؤول (اختياري)', 'Holder name (optional)')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              {props.user.role_code === 'owner' ? (
                <>
                  <div>
                    <label className="mb-1 block font-semibold">
                      {tx('رصيد افتتاحي (ج.م، يقبل السالب)', 'Opening Balance (EGP, +/-)')}
                    </label>
                    <input
                      value={walletOpeningEgp}
                      onChange={(e) => setWalletOpeningEgp(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                    />
                  </div>
                  {walletOpeningEgp.trim() !== '' && walletOpeningEgp.trim() !== '0' ? (
                    <div>
                      <label className="mb-1 block font-semibold">
                        {tx('رمز المالك (للرصيد الافتتاحي)', 'Owner PIN (Opening Balance)')}
                      </label>
                      <input
                        type="password"
                        value={walletOpeningPin}
                        onChange={(e) => setWalletOpeningPin(e.target.value)}
                        placeholder="••••"
                        className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                      />
                    </div>
                  ) : null}
                </>
              ) : null}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={walletAllowNegative}
                  onChange={(e) => setWalletAllowNegative(e.target.checked)}
                />
                <span>{tx('السماح بالصرف بالسالب', 'Allow negative balance')}</span>
              </label>
              <div>
                <label className="mb-1 block font-semibold">{tx('ملاحظات', 'Notes')}</label>
                <input
                  value={walletNotes}
                  onChange={(e) => setWalletNotes(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <Button type="submit" variant="primary" disabled={submitting} className="w-full">
                <span>{tx('حفظ العهدة', 'Create Wallet')}</span>
              </Button>
            </form>

            <hr className="my-5 border-[var(--outline-subtle)]" />

            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
              <ArrowLeftRight className="h-4 w-4" />
              <span>{tx('تغذية / تحويل بين خزائن', 'Transfer Between Wallets')}</span>
            </h2>
            <form onSubmit={(e) => void handleRecordTransfer(e)} className="space-y-2.5 text-xs">
              <div>
                <label className="mb-1 block font-semibold">{tx('من', 'From')}</label>
                <select
                  value={trFromWalletId}
                  onChange={(e) => setTrFromWalletId(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  {wallets
                    .filter((w) => w.is_active)
                    .map((w) => (
                      <option key={w.wallet_id} value={w.wallet_id}>
                        {w.name} ({formatEgp(w.balance_piasters, lang)})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('إلى', 'To')}</label>
                <select
                  value={trToWalletId}
                  onChange={(e) => setTrToWalletId(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  {wallets
                    .filter((w) => w.is_active)
                    .map((w) => (
                      <option key={w.wallet_id} value={w.wallet_id}>
                        {w.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={trAmountEgp}
                  onChange={(e) => setTrAmountEgp(e.target.value)}
                  placeholder={tx('المبلغ (ج.م)', 'Amount (EGP)')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                />
                <input
                  type="date"
                  value={trDate}
                  onChange={(e) => setTrDate(e.target.value)}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                />
              </div>
              <input
                value={trDesc}
                onChange={(e) => setTrDesc(e.target.value)}
                placeholder={tx('وصف التحويل', 'Transfer note')}
                className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              />
              <Button type="submit" variant="secondary" disabled={submitting} className="w-full">
                <span>{tx('ترحيل التحويل', 'Post Transfer')}</span>
              </Button>
            </form>
          </Card>

          <Card padded className="lg:col-span-2">
            <h2 className="mb-3 text-sm font-bold">{tx('دليل الخزائن والعهد', 'Wallets Directory')}</h2>
            <div className="space-y-3">
              {wallets.map((w) => (
                <div
                  key={w.wallet_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-3.5 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[var(--ink-primary)]">{w.name}</span>
                      <Badge tone="info">{w.code}</Badge>
                      <Badge tone="neutral">{w.account_code}</Badge>
                      {w.is_negative_owed_to_holder ? (
                        <Badge tone="warning">{tx('مستحق للمسؤول', 'Owed')}</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-[var(--ink-secondary)]">
                      {w.holder_name ?? tx('خزينة عامة', 'General Safe')} ·{' '}
                      {tx('وارد', 'In')}: {formatEgp(w.total_inflow_piasters, lang)} ·{' '}
                      {tx('منصرف', 'Out')}: {formatEgp(w.total_outflow_piasters, lang)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-bold tabular-nums">
                      {formatEgp(w.balance_piasters, lang)}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleToggleAllowNegative(w)}
                    >
                      <span>
                        {w.allow_negative ? tx('قفل السالب', 'Lock -') : tx('فتح السالب', 'Allow -')}
                      </span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setSettlementWalletId(w.wallet_id);
                        setTab('settlement');
                      }}
                    >
                      <span>{tx('تصفية', 'Settle')}</span>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'spend' ? (
        <div className="grid gap-5 lg:grid-cols-3">
          <Card padded className="lg:col-span-1">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
              <Coins className="h-4 w-4" />
              <span>{tx('صرف أو سداد من العهدة', 'Custody Spend')}</span>
            </h2>
            <form onSubmit={(e) => void handleRecordSpend(e)} className="space-y-2.5 text-xs">
              <div>
                <label className="mb-1 block font-semibold">{tx('العهدة / الخزينة', 'Wallet')}</label>
                <select
                  value={spendWalletId}
                  onChange={(e) => setSpendWalletId(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  {wallets
                    .filter((w) => w.is_active)
                    .map((w) => (
                      <option key={w.wallet_id} value={w.wallet_id}>
                        {w.name} ({formatEgp(w.balance_piasters, lang)})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-semibold">{tx('بند الصرف', 'Spend Mode')}</label>
                <select
                  value={spendKind}
                  onChange={(e) =>
                    setSpendKind(
                      e.target.value as
                        | 'expense'
                        | 'fixed_asset'
                        | 'supplier_payment'
                        | 'employee_advance',
                    )
                  }
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  <option value="expense">{tx('مصروف تشغيلي / إداري', 'Operating Expense')}</option>
                  <option value="fixed_asset">{tx('شراء أصل ثابت', 'Fixed Asset')}</option>
                  <option value="supplier_payment">{tx('سداد لمورد آجل', 'Supplier Payment')}</option>
                  <option value="employee_advance">{tx('سلفة موظف', 'Employee Advance')}</option>
                </select>
              </div>

              {spendKind === 'expense' ? (
                <div>
                  <label className="mb-1 block font-semibold">{tx('حساب المصروف', 'Expense Account')}</label>
                  <select
                    value={spendTargetAccountId}
                    onChange={(e) => setSpendTargetAccountId(e.target.value)}
                    className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                  >
                    {expenseAccounts.map((a) => (
                      <option key={a.account_id} value={a.account_id}>
                        {a.code} — {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {spendKind === 'fixed_asset' ? (
                <>
                  <div>
                    <label className="mb-1 block font-semibold">{tx('حساب الأصل الثابت', 'Asset Account')}</label>
                    <select
                      value={spendTargetAccountId}
                      onChange={(e) => setSpendTargetAccountId(e.target.value)}
                      className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                    >
                      {assetAccounts.map((a) => (
                        <option key={a.account_id} value={a.account_id}>
                          {a.code} — {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    value={spendAssetName}
                    onChange={(e) => setSpendAssetName(e.target.value)}
                    placeholder={tx('اسم الأصل الثابت', 'Fixed asset name')}
                    className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                  />
                </>
              ) : null}

              {spendKind === 'supplier_payment' ? (
                <div>
                  <label className="mb-1 block font-semibold">{tx('المورد', 'Supplier')}</label>
                  <select
                    value={spendSupplierId}
                    onChange={(e) => setSpendSupplierId(e.target.value)}
                    className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                  >
                    {props.bootstrap.suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {spendKind === 'employee_advance' ? (
                <input
                  value={spendEmployeeName}
                  onChange={(e) => setSpendEmployeeName(e.target.value)}
                  placeholder={tx('اسم الموظف المستلم للسلفة', 'Employee name')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <input
                  value={spendAmountEgp}
                  onChange={(e) => setSpendAmountEgp(e.target.value)}
                  placeholder={tx('المبلغ (ج.م)', 'Amount (EGP)')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                />
                <input
                  type="date"
                  value={spendDate}
                  onChange={(e) => setSpendDate(e.target.value)}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={spendCategory}
                  onChange={(e) => setSpendCategory(e.target.value)}
                  placeholder={tx('تصنيف رئيسي', 'Category')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <input
                  value={spendSubCategory}
                  onChange={(e) => setSpendSubCategory(e.target.value)}
                  placeholder={tx('بند فرعي', 'Subcategory')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <input
                value={spendRef}
                onChange={(e) => setSpendRef(e.target.value)}
                placeholder={tx('رقم مرجع / إيصال', 'Reference #')}
                className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              />
              <input
                value={spendDesc}
                onChange={(e) => setSpendDesc(e.target.value)}
                placeholder={tx('البيان', 'Description')}
                className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              />
              <Button type="submit" variant="primary" disabled={submitting} className="w-full">
                <span>{tx('تسجيل الصرف', 'Post Spend')}</span>
              </Button>
            </form>

            <hr className="my-5 border-[var(--outline-subtle)]" />

            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
              <UserCheck className="h-4 w-4" />
              <span>{tx('استرداد سلفة موظف', 'Recover Advance')}</span>
            </h2>
            <form onSubmit={(e) => void handleRecoverAdvance(e)} className="space-y-2.5 text-xs">
              <select
                value={recWalletId}
                onChange={(e) => setRecWalletId(e.target.value)}
                className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              >
                {wallets
                  .filter((w) => w.is_active)
                  .map((w) => (
                    <option key={w.wallet_id} value={w.wallet_id}>
                      {w.name}
                    </option>
                  ))}
              </select>
              <input
                value={recEmployee}
                onChange={(e) => setRecEmployee(e.target.value)}
                placeholder={tx('اسم الموظف', 'Employee name')}
                className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={recAmountEgp}
                  onChange={(e) => setRecAmountEgp(e.target.value)}
                  placeholder={tx('المبلغ (ج.م)', 'Amount (EGP)')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                />
                <input
                  type="date"
                  value={recDate}
                  onChange={(e) => setRecDate(e.target.value)}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                />
              </div>
              <Button type="submit" variant="secondary" disabled={submitting} className="w-full">
                <span>{tx('تحصيل السلفة', 'Recover Advance')}</span>
              </Button>
            </form>
          </Card>

          <Card padded className="lg:col-span-2">
            <h2 className="mb-3 text-sm font-bold">{tx('سجل الصرف والسلف والتحويلات', 'Spend & Advances Ledger')}</h2>
            <DataTable
              columns={txColumns}
              rows={transactions}
              getRowKey={(r) => r.tx_id}
              emptyTitle={tx('لا توجد مصروفات أو سلف', 'No spend transactions')}
            />
          </Card>
        </div>
      ) : null}

      {tab === 'revenues' ? (
        <div className="grid gap-5 lg:grid-cols-3">
          <Card padded className="lg:col-span-1 space-y-5">
            <div>
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
                <Building2 className="h-4 w-4" />
                <span>{tx('تسجيل إيراد يومي', 'Record Daily Revenue')}</span>
              </h2>
              <form onSubmit={(e) => void handleRecordRevenue(e)} className="space-y-2.5 text-xs">
                <select
                  value={revSourceId}
                  onChange={(e) => setRevSourceId(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  {revenueSources
                    .filter((s) => s.is_active)
                    .map((s) => (
                      <option key={s.revenue_source_id} value={s.revenue_source_id}>
                        {s.name} ({s.revenue_account_code})
                      </option>
                    ))}
                </select>
                <select
                  value={revWalletId}
                  onChange={(e) => setRevWalletId(e.target.value)}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  {wallets
                    .filter((w) => w.is_active)
                    .map((w) => (
                      <option key={w.wallet_id} value={w.wallet_id}>
                        {w.name}
                      </option>
                    ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={revAmountEgp}
                    onChange={(e) => setRevAmountEgp(e.target.value)}
                    placeholder={tx('المبلغ (ج.م)', 'Amount (EGP)')}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                  />
                  <input
                    type="date"
                    value={revDate}
                    onChange={(e) => setRevDate(e.target.value)}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={revMethod}
                    onChange={(e) => setRevMethod(e.target.value)}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                  >
                    <option value="cash">{tx('نقدي', 'Cash')}</option>
                    <option value="instapay">{tx('إنستاباي', 'InstaPay')}</option>
                    <option value="card">{tx('بطاقة', 'Card')}</option>
                    <option value="bank_transfer">{tx('تحويل بنكي', 'Bank')}</option>
                  </select>
                  <input
                    value={revSubCat}
                    onChange={(e) => setRevSubCat(e.target.value)}
                    placeholder={tx('بند فرعي', 'Subcategory')}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                  />
                </div>
                <input
                  value={revDesc}
                  onChange={(e) => setRevDesc(e.target.value)}
                  placeholder={tx('بيان الإيراد', 'Description')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <Button type="submit" variant="primary" disabled={submitting} className="w-full">
                  <span>{tx('توريد الإيراد', 'Post Revenue')}</span>
                </Button>
              </form>
            </div>

            <hr className="border-[var(--outline-subtle)]" />

            <div>
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
                <KeyRound className="h-4 w-4 text-[var(--tone-warning-ink)]" />
                <span>{tx('تمويل المالك / جاري الشريك', 'Owner Financing')}</span>
              </h2>
              <form
                onSubmit={(e) => void handleRecordOwnerFinancing(e)}
                className="space-y-2.5 text-xs"
              >
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={ofDirection}
                    onChange={(e) => setOfDirection(e.target.value as 'in' | 'out')}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                  >
                    <option value="in">{tx('إيداع تمويل للمشروع', 'Cash In')}</option>
                    <option value="out">{tx('رد تمويل للمالك', 'Repay Owner')}</option>
                  </select>
                  <select
                    value={ofWalletId}
                    onChange={(e) => setOfWalletId(e.target.value)}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                  >
                    {wallets
                      .filter((w) => w.is_active)
                      .map((w) => (
                        <option key={w.wallet_id} value={w.wallet_id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={ofAmountEgp}
                    onChange={(e) => setOfAmountEgp(e.target.value)}
                    placeholder={tx('المبلغ (ج.م)', 'Amount (EGP)')}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 tabular-nums"
                  />
                  <input
                    type="date"
                    value={ofDate}
                    onChange={(e) => setOfDate(e.target.value)}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2.5 py-2"
                  />
                </div>
                <input
                  type="password"
                  value={ofOwnerPin}
                  onChange={(e) => setOfOwnerPin(e.target.value)}
                  placeholder={tx('رمز المالك (Owner PIN)', 'Owner PIN')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <input
                  value={ofDesc}
                  onChange={(e) => setOfDesc(e.target.value)}
                  placeholder={tx('ملاحظات', 'Notes')}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <Button type="submit" variant="secondary" disabled={submitting} className="w-full">
                  <span>{tx('اعتماد التمويل', 'Post Financing')}</span>
                </Button>
              </form>
            </div>
          </Card>

          <Card padded className="lg:col-span-2 space-y-5">
            <div>
              <h2 className="mb-3 text-sm font-bold">{tx('إضافة مصدر إيراد جديد', 'Add Revenue Source')}</h2>
              <form
                onSubmit={(e) => void handleCreateRevenueSource(e)}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <input
                  value={rsName}
                  onChange={(e) => setRsName(e.target.value)}
                  placeholder={tx('اسم المصدر (مثال: تذاكر الدخول / إيجار)', 'Source name')}
                  className="min-w-[200px] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <select
                  value={rsKind}
                  onChange={(e) =>
                    setRsKind(
                      e.target.value as
                        | 'tickets'
                        | 'tenant_rent'
                        | 'utility_recovery'
                        | 'sub_activity'
                        | 'other',
                    )
                  }
                  className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                >
                  <option value="tickets">{tx('تذاكر', 'Tickets')}</option>
                  <option value="tenant_rent">{tx('إيجارات مستأجرين', 'Tenant Rent')}</option>
                  <option value="utility_recovery">{tx('استرداد مرافق', 'Utilities')}</option>
                  <option value="sub_activity">{tx('أنشطة فرعية', 'Sub Activity')}</option>
                  <option value="other">{tx('أخرى', 'Other')}</option>
                </select>
                <input
                  value={rsSubCat}
                  onChange={(e) => setRsSubCat(e.target.value)}
                  placeholder={tx('بند افتراضي', 'Default sub')}
                  className="w-[140px] rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
                />
                <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                  <span>{tx('إضافة مصدر', 'Add Source')}</span>
                </Button>
              </form>
            </div>

            <div>
              <h2 className="mb-2 text-sm font-bold">{tx('مصادر الإيراد المسجلة', 'Revenue Sources')}</h2>
              <div className="grid gap-2 sm:grid-cols-2">
                {revenueSources.map((s) => (
                  <div
                    key={s.revenue_source_id}
                    className="flex items-center justify-between rounded-[var(--radius-control)] border border-[var(--outline-subtle)] px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold">{s.name}</p>
                      <p className="text-[11px] text-[var(--ink-secondary)]">
                        {s.revenue_account_code} · {s.revenue_account_name}
                      </p>
                    </div>
                    <Badge tone={s.is_active ? 'success' : 'neutral'}>{s.code}</Badge>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h2 className="mb-2 text-sm font-bold">{tx('حركات الإيراد والتمويل', 'Revenue & Financing Log')}</h2>
              <DataTable
                columns={txColumns}
                rows={transactions.filter(
                  (tr) =>
                    tr.tx_type === 'revenue_collection' ||
                    tr.tx_type === 'owner_financing_in' ||
                    tr.tx_type === 'owner_financing_out',
                )}
                getRowKey={(r) => r.tx_id}
                emptyTitle={tx('لا توجد إيرادات مسجلة بعد', 'No revenue transactions')}
              />
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'settlement' ? (
        <div className="space-y-4">
          <Card padded className="no-print flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold">{tx('العهدة:', 'Wallet:')}</span>
              <select
                value={settlementWalletId}
                onChange={(e) => setSettlementWalletId(e.target.value)}
                className="min-w-[220px] rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
              >
                {wallets.map((w) => (
                  <option key={w.wallet_id} value={w.wallet_id}>
                    {w.name} ({w.account_code})
                  </option>
                ))}
              </select>
              <Button variant="secondary" size="sm" onClick={() => void loadSettlement()}>
                <span>{tx('تحديث التصفية', 'Generate')}</span>
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={exportSettlementCsv} disabled={!settlement}>
                <Download className="h-3.5 w-3.5" />
                <span>CSV</span>
              </Button>
              <Button variant="secondary" size="sm" onClick={exportSettlementXlsx} disabled={!settlement}>
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>Excel</span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => window.print()} disabled={!settlement}>
                <Printer className="h-3.5 w-3.5" />
                <span>{tx('طباعة التصفية', 'Print')}</span>
              </Button>
            </div>
          </Card>

          {settlement ? (
            <Card padded className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--outline-subtle)] pb-4">
                <div>
                  <h2 className="text-lg font-bold text-[var(--ink-primary)]">
                    {tx('كشف تصفية العهدة:', 'Custody Settlement Statement:')}{' '}
                    {settlement.wallet.name}
                  </h2>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    {tx('الحساب المحاسبي:', 'GL Account:')} {settlement.wallet.account_code} —{' '}
                    {settlement.wallet.account_name} · {settlement.from_date} → {settlement.to_date}
                  </p>
                </div>
                <Badge tone={settlement.variance_piasters === 0 ? 'success' : 'danger'}>
                  {tx('فرق التطابق:', 'Variance:')}{' '}
                  {formatEgp(settlement.variance_piasters, lang)}
                </Badge>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[var(--ink-secondary)]">{tx('رصيد أول المدة', 'Opening')}</p>
                  <p className="mt-1 text-base font-bold tabular-nums">
                    {formatEgp(settlement.opening_balance_piasters, lang)}
                  </p>
                </div>
                <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[var(--ink-secondary)]">
                    {tx('إجمالي الوارد', 'Total Inflow')} ({settlement.inflow_count})
                  </p>
                  <p className="mt-1 text-base font-bold tabular-nums text-[var(--tone-success-ink)]">
                    {formatEgp(settlement.total_inflow_piasters, lang)}
                  </p>
                </div>
                <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[var(--ink-secondary)]">
                    {tx('إجمالي المنصرف', 'Total Outflow')} ({settlement.outflow_count})
                  </p>
                  <p className="mt-1 text-base font-bold tabular-nums text-[var(--tone-danger-ink)]">
                    {formatEgp(settlement.total_outflow_piasters, lang)}
                  </p>
                </div>
                <div className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] p-3">
                  <p className="text-[var(--ink-secondary)]">{tx('الرصيد الختامي', 'Closing Balance')}</p>
                  <p className="mt-1 text-base font-bold tabular-nums">
                    {formatEgp(settlement.closing_balance_piasters, lang)}
                  </p>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2 text-xs">
                <div>
                  <h3 className="mb-2 font-bold">{tx('تفصيل الوارد حسب المصدر', 'Inflow by Source')}</h3>
                  <div className="space-y-1.5">
                    {settlement.inflow_by_source.map((s) => (
                      <div key={s.label} className="flex justify-between rounded bg-[var(--surface-subtle)] px-2.5 py-1.5">
                        <span>
                          {s.label} ({s.count})
                        </span>
                        <span className="font-bold tabular-nums">{formatEgp(s.amount_piasters, lang)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <h3 className="mb-2 font-bold">{tx('تفصيل المنصرف حسب البند', 'Outflow by Category')}</h3>
                  <div className="space-y-1.5">
                    {settlement.outflow_by_category.map((c) => (
                      <div key={c.category} className="flex justify-between rounded bg-[var(--surface-subtle)] px-2.5 py-1.5">
                        <span>
                          {c.category} ({c.count})
                        </span>
                        <span className="font-bold tabular-nums">{formatEgp(c.amount_piasters, lang)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <DataTable
                columns={[
                  {
                    key: 'd',
                    header: tx('التاريخ', 'Date'),
                    render: (r) => <span className="tabular-nums">{formatDateShort(r.operational_date)}</span>,
                  },
                  {
                    key: 'n',
                    header: tx('المرجع', 'Tx #'),
                    render: (r) => <span className="font-mono text-xs">{r.tx_number}</span>,
                  },
                  {
                    key: 'cat',
                    header: tx('الباب / البند', 'Category'),
                    render: (r) => (
                      <span>{[r.category_label, r.sub_category_label].filter(Boolean).join(' / ') || txTypeLabel(r.tx_type)}</span>
                    ),
                  },
                  {
                    key: 'desc',
                    header: tx('البيان', 'Description'),
                    render: (r) => <span>{r.description}</span>,
                  },
                  {
                    key: 'amt',
                    header: tx('الحركة', 'Amount'),
                    align: 'end',
                    numeric: true,
                    render: (r) => (
                      <span
                        className={`font-semibold tabular-nums ${
                          r.direction === 'in'
                            ? 'text-[var(--tone-success-ink)]'
                            : 'text-[var(--tone-danger-ink)]'
                        }`}
                      >
                        {r.direction === 'in' ? '+' : '-'}
                        {formatEgp(r.amount_piasters, lang)}
                      </span>
                    ),
                  },
                  {
                    key: 'run',
                    header: tx('الرصيد التراكمي', 'Running'),
                    align: 'end',
                    numeric: true,
                    render: (r) => <span className="font-bold tabular-nums">{formatEgp(r.running_balance_piasters, lang)}</span>,
                  },
                ]}
                rows={settlement.ledger_rows}
                getRowKey={(r) => r.tx_id}
                emptyTitle={tx('لا توجد حركات في الفترة', 'No ledger rows in period')}
              />
            </Card>
          ) : null}
        </div>
      ) : null}

      <Modal
        open={cancelTarget !== null}
        title={tx('عكس حركة بقيد عكسي', 'Reverse Transaction')}
        subtitle={
          cancelTarget
            ? tx(
                `الحركة ${cancelTarget.tx_number} بقيمة ${formatEgp(cancelTarget.amount_piasters, lang)} — لن يُحذف أي سطر تاريخي`,
                `Tx ${cancelTarget.tx_number} (${formatEgp(cancelTarget.amount_piasters, lang)}) — historical row preserved`,
              )
            : undefined
        }
        onClose={() => setCancelTarget(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCancelTarget(null)}>
              <span>{tx('تراجع', 'Cancel')}</span>
            </Button>
            <Button variant="danger" size="sm" onClick={() => void handleConfirmCancel()} disabled={submitting}>
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>{tx('تأكيد العكس', 'Confirm Reversal')}</span>
            </Button>
          </div>
        }
      >
        <div className="space-y-2 text-xs">
          <label className="block font-semibold">{tx('سبب الإلغاء العكسي', 'Reason')}</label>
          <input
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder={tx('مثال: خطأ في المبلغ أو الحساب', 'e.g. Wrong amount')}
            className="w-full rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2"
          />
        </div>
      </Modal>
    </div>
  );
}
