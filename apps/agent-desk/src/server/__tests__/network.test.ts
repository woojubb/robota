import { expect, it } from 'vitest';

import { networkOf } from '../network';

it('counts IPv4 by address and IPv6 by the /64 it is in', () => {
  expect(networkOf('203.0.113.9')).toBe('203.0.113.9');
  expect(networkOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
  expect(networkOf('2001:0db8:0000:0012:ffff:1:2:3')).toBe(networkOf('2001:db8:0:12::1'));
  expect(networkOf('2001:db8:0:13::1')).not.toBe(networkOf('2001:db8:0:12::1'));
  expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
});
