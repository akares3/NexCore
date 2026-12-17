import crypto from 'node:crypto';
import { executeRegisteredAction } from '@nexcore/core';
import type { StockTransferRecord } from '@nexcore/inventory';
import type { RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type { BootstrapEnrichContext, PluginRouteRegistry } from './route-context.js';

export const nexstockServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexstock',
  inject: ['http.routes'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unregBootstrap = ctx.on<[BootstrapEnrichContext]>('bootstrap.enrich', (enrichCtx) => {
      const enabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexstock',
      );
      if (!enabled) {
        const nexbooksEnabled = enrichCtx.harness.isPluginEnabled(
          enrichCtx.db,
          enrichCtx.branchId,
          'nexcore.plugin.nexbooks',
        );
        if (!nexbooksEnabled) {
          enrichCtx.payload['suppliers'] = [];
        }
        enrichCtx.payload['transfers'] = [];
        enrichCtx.payload['item_modifiers'] = {};
        return;
      }
      const modRes = executeRegisteredAction(
        'inventory.modifier.list',
        {},
        { db: enrichCtx.db, actorType: 'system', branchId: enrichCtx.branchId },
      ).data as {
        groups: Array<{
          id: string;
          name: string;
          min_select: number;
          max_select: number;
          modifiers: Array<{
            id: string;
            name: string;
            modifier_behavior: 'add' | 'free_note' | 'exclude';
            price_piasters: number;
          }>;
          linked_items: Array<{ item_id: string; sort_order: number }>;
        }>;
      };
      const itemModifiers: Record<
        string,
        Array<{
          id: string;
          name: string;
          min_select: number;
          max_select: number;
          modifiers: Array<{
            id: string;
            name: string;
            modifier_behavior: 'add' | 'free_note' | 'exclude';
            price_piasters: number;
          }>;
        }>
      > = {};
      for (const grp of modRes.groups ?? []) {
        for (const link of grp.linked_items ?? []) {
          const list = itemModifiers[link.item_id] ?? [];
          list.push({
            id: grp.id,
            name: grp.name,
            min_select: grp.min_select,
            max_select: grp.max_select,
            modifiers: grp.modifiers,
          });
          itemModifiers[link.item_id] = list;
        }
      }
      enrichCtx.payload['item_modifiers'] = itemModifiers;

      const supRes = executeRegisteredAction(
        'inventory.supplier.list',
        {},
        { db: enrichCtx.db, actorType: 'system', branchId: enrichCtx.branchId },
      ).data as { suppliers: unknown[] };
      enrichCtx.payload['suppliers'] = supRes.suppliers ?? [];

      const roleCode = enrichCtx.session?.roleCode ?? 'owner';
      const canBackOffice =
        roleCode === 'owner' || roleCode === 'manager' || roleCode === 'accountant';
      if (!canBackOffice) {
        enrichCtx.payload['transfers'] = [];
        return;
      }
      const transferInput = roleCode === 'owner' ? {} : { branch_id: enrichCtx.branchId };
      const transfersRes = executeRegisteredAction(
        'inventory.transfer.list',
        transferInput,
        { db: enrichCtx.db, actorType: 'system', branchId: enrichCtx.branchId },
      ).data as { transfers: StockTransferRecord[] };
      enrichCtx.payload['transfers'] = transfersRes.transfers ?? [];
    });
    ctx.effect(unregBootstrap);

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexstock',
      matches: (method, pathname) =>
        (method === 'POST' &&
          (pathname === '/api/warehouses' ||
            pathname === '/api/categories' ||
            pathname === '/api/items/create' ||
            pathname === '/api/purchases/record' ||
            pathname === '/api/purchases/settle' ||
            pathname === '/api/stock/duplicate-check')) ||
        (method === 'PUT' && pathname.startsWith('/api/items/')) ||
        (method === 'GET' &&
          (pathname === '/api/purchases' ||
            pathname === '/api/transfers' ||
            pathname === '/api/recipes')),
      async handle(reqCtx) {
        const { method, pathname, req, res, reqUrl, db, session, defaultBranchId, defaultDeviceId } =
          reqCtx;

        if (method === 'POST' && pathname === '/api/warehouses') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = typeof body['branch_id'] === 'string' ? body['branch_id'].trim() : '';
          const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
          if (!branchId || !name) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'الفرع واسم المخزن مطلوبان' });
            return;
          }
          reqCtx.assertBranchAccess(session, branchId);
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId);

          const whRes = executeRegisteredAction(
            'inventory.warehouse.create',
            {
              branch_id: branchId,
              name,
              ...(body['is_default_prep_warehouse'] === 1 || body['is_default_prep_warehouse'] === true
                ? { is_default_prep_warehouse: 1 }
                : {}),
            },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as {
            warehouse_id: string;
            branch_id: string;
            name: string;
            is_default_prep_warehouse?: number;
            created_at?: string;
          };

          reqCtx.sendJson(res, 200, {
            ok: true,
            warehouse: {
              id: whRes.warehouse_id,
              branch_id: whRes.branch_id,
              name: whRes.name,
              is_default_prep_warehouse: whRes.is_default_prep_warehouse ?? 0,
              created_at: whRes.created_at ?? new Date().toISOString(),
            },
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/categories') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
          if (!name) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'اسم التصنيف مطلوب' });
            return;
          }
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : defaultDeviceId;

          const catRes = executeRegisteredAction(
            'inventory.category.create',
            {
              name,
              ...(typeof body['sort_order'] === 'number' ? { sort_order: body['sort_order'] } : {}),
            },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId: defaultBranchId,
            },
          ).data as { category_id: string; name: string; sort_order: number };

          reqCtx.sendJson(res, 200, {
            ok: true,
            category: { id: catRes.category_id, name: catRes.name, sort_order: catRes.sort_order },
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/items/create') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const actorId = session.userId;
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : defaultDeviceId;
          const barcodeRaw = typeof body['barcode'] === 'string' ? body['barcode'].trim() : '';
          const skuRaw = typeof body['sku'] === 'string' ? body['sku'].trim() : '';
          const sku = skuRaw || `SKU-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

          const costMilli =
            typeof body['avg_cost_milli_piasters'] === 'number'
              ? Math.max(0, Math.round(body['avg_cost_milli_piasters']))
              : 0;
          const salePrice =
            typeof body['sale_price_piasters'] === 'number'
              ? Math.max(0, Math.round(body['sale_price_piasters']))
              : 0;

          const created = executeRegisteredAction(
            'inventory.item.create',
            {
              sku,
              barcode: barcodeRaw || undefined,
              name: body['name'],
              category_id: body['category_id'] ?? 'cat_default',
              item_type: body['item_type'] ?? 'ready_item',
              base_unit: body['base_unit'] ?? 'piece',
              purchase_unit_name: body['purchase_unit_name'] ?? body['base_unit'] ?? 'piece',
              conversion_to_base: body['conversion_to_base'] ?? 1,
              avg_cost_milli_piasters: costMilli,
              sale_price_piasters: salePrice,
              reorder_level_base_units: body['reorder_level_base_units'] ?? 5,
              prep_station: body['prep_station'] ?? 'none',
              vat_applicable: body['vat_applicable'] ?? 1,
              auto_86_on_zero_stock: body['auto_86_on_zero_stock'] ?? 0,
            },
            {
              db,
              actorType: 'user',
              actorId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId: defaultBranchId,
            },
          ).data as { id: string; sku: string; name: string };

          const color = typeof body['color'] === 'string' ? body['color'].trim() : '';
          if (color) {
            executeRegisteredAction(
              'inventory.item.update',
              { item_id: created.id, color },
              {
                db,
                actorType: 'user',
                actorId,
                deviceId,
                enforcePluginEntitlements: true,
                branchId: defaultBranchId,
              },
            );
          }

          const openingQty =
            typeof body['opening_qty_base_units'] === 'number'
              ? Math.trunc(body['opening_qty_base_units'])
              : 0;
          const openingWh =
            typeof body['opening_warehouse_id'] === 'string'
              ? body['opening_warehouse_id'].trim()
              : '';

          if (openingQty > 0 && openingWh) {
            const whBranchRow = db
              .prepare('SELECT branch_id FROM warehouses WHERE id = ?')
              .get(openingWh) as { branch_id: string } | undefined;
            const whBranchId = whBranchRow?.branch_id ?? session.branchId ?? defaultBranchId;
            reqCtx.assertBranchAccess(session, whBranchId);
            executeRegisteredAction(
              'inventory.stock.opening',
              {
                warehouse_id: openingWh,
                item_id: created.id,
                qty_base_units: openingQty,
                unit_cost_milli_piasters: costMilli,
              },
              {
                db,
                actorType: 'user',
                actorId,
                deviceId,
                enforcePluginEntitlements: true,
                branchId: whBranchId,
              },
            );
          }

          reqCtx.sendJson(res, 200, { ok: true, item: created });
          return;
        }

        if (method === 'PUT' && pathname.startsWith('/api/items/')) {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const itemId = decodeURIComponent(pathname.slice('/api/items/'.length)).trim();
          if (!itemId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'معرّف المنتج مطلوب' });
            return;
          }
          const existing = db.prepare('SELECT id FROM items WHERE id = ?').get(itemId) as
            | { id: string }
            | undefined;
          if (!existing) {
            reqCtx.sendJson(res, 404, { ok: false, error: 'المنتج غير موجود' });
            return;
          }

          const body = await reqCtx.readJsonBody(req);
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : defaultDeviceId;

          const updatePayload: Record<string, unknown> = { item_id: itemId };
          if ('name' in body) {
            const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
            if (!name) {
              reqCtx.sendJson(res, 400, { ok: false, error: 'اسم المنتج مطلوب' });
              return;
            }
            updatePayload['name'] = name;
          }
          if ('barcode' in body && typeof body['barcode'] === 'string' && body['barcode'].trim()) {
            updatePayload['barcode'] = body['barcode'].trim();
          }
          if (
            'category_id' in body &&
            typeof body['category_id'] === 'string' &&
            body['category_id'].trim()
          ) {
            updatePayload['category_id'] = body['category_id'].trim();
          }
          if (typeof body['sale_price_piasters'] === 'number') {
            updatePayload['sale_price_piasters'] = Math.max(0, Math.round(body['sale_price_piasters']));
          }
          if (typeof body['reorder_level_base_units'] === 'number') {
            updatePayload['reorder_level_base_units'] = Math.max(
              0,
              Math.round(body['reorder_level_base_units']),
            );
          }
          if (typeof body['prep_station'] === 'string') {
            const prepStationRaw = body['prep_station'].trim();
            updatePayload['prep_station'] =
              prepStationRaw === 'bar' || prepStationRaw === 'kitchen' ? prepStationRaw : 'none';
          }
          if ('vat_applicable' in body) {
            updatePayload['vat_applicable'] =
              body['vat_applicable'] === 0 || body['vat_applicable'] === false ? 0 : 1;
          }
          if (typeof body['color'] === 'string' && body['color'].trim()) {
            updatePayload['color'] = body['color'].trim();
          }

          const targetBranchId = session.branchId ?? defaultBranchId;
          reqCtx.assertBranchAccess(session, targetBranchId);
          const updRes = executeRegisteredAction('inventory.item.update', updatePayload, {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId,
            enforcePluginEntitlements: true,
            branchId: targetBranchId,
          }).data as { item_id: string; updated_at: string; item: unknown };

          reqCtx.sendJson(res, 200, {
            ok: true,
            item_id: updRes.item_id,
            updated_at: updRes.updated_at,
            item: updRes.item,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/purchases') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const branchParam = reqUrl.searchParams.get('branch_id')?.trim();
          const scopedBranch = branchParam
            ? reqCtx.resolveEffectiveBranchId(db, branchParam)
            : session.roleCode !== 'owner' && session.branchId
              ? session.branchId
              : undefined;
          if (scopedBranch) {
            reqCtx.assertBranchAccess(session, scopedBranch);
          }
          const guardBranchId = scopedBranch ?? session.branchId ?? defaultBranchId;
          const execCtx = {
            db,
            actorType: 'user' as const,
            actorId: session.userId,
            deviceId: defaultDeviceId,
            enforcePluginEntitlements: true,
            branchId: guardBranchId,
          };
          const supRes = executeRegisteredAction(
            'inventory.supplier.list',
            {
              ...(scopedBranch ? { branch_id: scopedBranch } : {}),
              include_inactive: reqUrl.searchParams.get('include_inactive') === 'true',
            },
            execCtx,
          ).data as { suppliers: Array<Record<string, unknown>> };
          const invRes = executeRegisteredAction(
            'inventory.purchase.list',
            {
              ...(scopedBranch ? { branch_id: scopedBranch } : {}),
              limit: 100,
              offset: 0,
            },
            execCtx,
          ).data as { invoices: Array<Record<string, unknown>>; total_count: number };

          reqCtx.sendJson(res, 200, {
            ok: true,
            suppliers: supRes.suppliers,
            invoices: invRes.invoices,
            total_count: invRes.total_count,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/purchases/record') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const actorId = session.userId;
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : defaultDeviceId;

          const whId = typeof body['warehouse_id'] === 'string' ? body['warehouse_id'].trim() : '';
          const whRow = whId
            ? (db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(whId) as
                | { branch_id: string }
                | undefined)
            : undefined;
          const postBranchId =
            (typeof body['branch_id'] === 'string' && body['branch_id'].trim()) ||
            whRow?.branch_id ||
            session.branchId ||
            defaultBranchId;
          reqCtx.assertBranchAccess(session, postBranchId);
          const invoiceDate =
            typeof body['invoice_date'] === 'string' && body['invoice_date'].trim()
              ? body['invoice_date'].trim()
              : new Date().toISOString().slice(0, 10);

          const purchaseRes = executeRegisteredAction(
            'inventory.purchase.recordWithGl',
            {
              branch_id: postBranchId,
              warehouse_id: body['warehouse_id'],
              supplier_id: body['supplier_id'],
              invoice_number: body['invoice_number'],
              invoice_date: invoiceDate,
              created_by: actorId,
              lines: body['lines'],
            },
            {
              db,
              actorType: 'user',
              actorId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId: postBranchId,
            },
          ).data as {
            purchase_invoice_id: string;
            supplier_id: string;
            invoice_number: string;
            subtotal_piasters: number;
            vat_input_receivable_piasters: number;
            total_piasters: number;
            status: string;
            journal_entry_id: string | null;
          };

          reqCtx.sendJson(res, 200, {
            ok: true,
            purchase: purchaseRes,
            journal_entry_id: purchaseRes.journal_entry_id,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/purchases/settle') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const actorId = session.userId;
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : defaultDeviceId;
          const purchaseInvoiceId =
            typeof body['purchase_invoice_id'] === 'string' ? body['purchase_invoice_id'].trim() : '';
          const invRow = purchaseInvoiceId
            ? (db
                .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
                .get(purchaseInvoiceId) as { branch_id: string } | undefined)
            : undefined;
          const targetBranchId = invRow?.branch_id ?? session.branchId ?? defaultBranchId;
          reqCtx.assertBranchAccess(session, targetBranchId);

          const settleRes = executeRegisteredAction(
            'inventory.purchase.settleWithGl',
            {
              purchase_invoice_id: body['purchase_invoice_id'],
              amount_piasters: body['amount_piasters'],
              paid_from_account_role: body['paid_from_account_role'],
            },
            {
              db,
              actorType: 'user',
              actorId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId: targetBranchId,
            },
          ).data as {
            purchase_invoice_id: string;
            supplier_id: string;
            paid_amount_piasters: number;
            remaining_payable_piasters: number;
            status: string;
            journal_entry_id: string | null;
          };

          reqCtx.sendJson(res, 200, {
            ok: true,
            settlement: settleRes,
            journal_entry_id: settleRes.journal_entry_id,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/recipes') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const execCtx = {
            db,
            actorType: 'user' as const,
            actorId: session.userId,
            deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
            enforcePluginEntitlements: true,
            branchId,
          };
          const recData = executeRegisteredAction(
            'inventory.recipe.list',
            {
              ...(reqUrl.searchParams.get('item_id')
                ? { item_id: reqUrl.searchParams.get('item_id') }
                : {}),
            },
            execCtx,
          ).data as Record<string, unknown>;
          const modData = executeRegisteredAction('inventory.modifier.list', {}, execCtx)
            .data as { groups: unknown[] };

          reqCtx.sendJson(res, 200, {
            ok: true,
            ...recData,
            modifier_groups: modData.groups,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/stock/duplicate-check') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const checkRes = executeRegisteredAction(
            'inventory.duplicateGuard.check',
            body,
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(checkRes as Record<string, unknown>) });
          return;
        }

        // GET /api/transfers
        const queryBranch = reqUrl.searchParams.get('branch_id')?.trim();
        const filterBranchId = queryBranch
          ? reqCtx.resolveEffectiveBranchId(db, queryBranch)
          : session.roleCode !== 'owner' && session.branchId
            ? session.branchId
            : undefined;
        if (filterBranchId) {
          reqCtx.assertBranchAccess(session, filterBranchId);
        }
        const guardBranchId = filterBranchId ?? session.branchId ?? defaultBranchId;
        const transfersRes = executeRegisteredAction(
          'inventory.transfer.list',
          { ...(filterBranchId ? { branch_id: filterBranchId } : {}) },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: defaultDeviceId,
            enforcePluginEntitlements: true,
            branchId: guardBranchId,
          },
        ).data as { transfers: StockTransferRecord[] };
        reqCtx.sendJson(res, 200, {
          ok: true,
          transfers: transfersRes.transfers,
        });
      },
    });

    ctx.effect(unreg);
  },
};
