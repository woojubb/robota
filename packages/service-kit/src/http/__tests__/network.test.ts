import { expect, it } from 'vitest';

import { networkOf } from '../network.js';

it('counts IPv4 by address and IPv6 by the /56 it is in', () => {
  expect(networkOf('203.0.113.9')).toBe('203.0.113.9');
  expect(networkOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
  expect(networkOf('2001:0db8:0000:0012:ffff:1:2:3')).toBe(networkOf('2001:db8:0:12::1'));
  // Another /64 of the same /56 is the same network; another /56 is not.
  expect(networkOf('2001:db8:0:13::1')).toBe(networkOf('2001:db8:0:12::1'));
  expect(networkOf('2001:db8:0:ff00::1')).toBe(networkOf('2001:db8:0:ffff::1'));
  expect(networkOf('2001:db8:0:100::1')).not.toBe(networkOf('2001:db8:0:12::1'));
  expect(networkOf('2001:db8:1:12::1')).not.toBe(networkOf('2001:db8:0:12::1'));
  expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/56');
});
