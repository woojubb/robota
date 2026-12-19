/** A Worker that uses everything the package gives. */
import * as wiki from '../../index.js';

export default { fetch: () => Response.json(Object.keys(wiki)) };
