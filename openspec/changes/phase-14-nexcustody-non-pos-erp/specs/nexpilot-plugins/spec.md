# Delta Spec: Pure Manual Plugin Mode & Non-POS Entitlements

## MODIFIED Requirements

### Requirement: Pure Manual Plugin Mode Default
All 9 official built-in plugins SHALL default to `default_enabled: true` and be enabled on fresh database initialization (`seedFreshCompanyDatabase`). `SettingsPage` SHALL remove the vertical Presets selector UI in favor of individual `Developer PIN`-gated plugin toggles (with dependent cascade modal when disabling a dependency such as `nexcore.plugin.nexcash` while `nexcore.plugin.nexkitchen` is enabled). `POST /api/plugins/preset` remains backward-compatible on the backend.
