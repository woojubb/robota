import { resolveBrowserHost } from './gui-host.js';
import { buildIdentity, mountWorkspace } from './main.js';
import { resolvePageProductIdentity } from './product-identity.js';

mountWorkspace(resolveBrowserHost({ document, location }), resolvePageProductIdentity(document, buildIdentity));
