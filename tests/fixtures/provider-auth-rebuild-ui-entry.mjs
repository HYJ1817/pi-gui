/* One test-only link root: shared production modal/state/API modules execute
 * exactly once, including before the chooser migration imports OAuth itself. */
import { openProvidersPanel, openAddProvider, openProviderAuthPanel } from '../../public/providers.js';
import { openProviderOAuthLogin, startProviderOAuthLogout } from '../../public/provider-management/oauth-login.js';
import { initSettingsSurface, resolveSettingsDestination } from '../../public/ui/settings-surface.js';
import { openProviderAccountDialog } from '../../public/provider-management/oauth-account-dialog.js';
export const providerAuthRebuildEntry = Object.freeze({ openProvidersPanel, openAddProvider, openProviderAuthPanel,
  openProviderOAuthLogin, startProviderOAuthLogout, openProviderAccountDialog, initSettingsSurface, resolveSettingsDestination });
