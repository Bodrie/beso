import { isPublicAddress } from './public-address.js';

describe('isPublicAddress', () => {
  it.each([
    '93.184.216.34',
    '1.1.1.1',
    '8.8.8.8',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
    '2a00:1450:4001:81b::200e',
  ])('lets the API reach %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    // The machine itself, and "any address".
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '::1',
    '::',
    // Private networks: the compose network, the LAN around the box.
    '10.0.0.5',
    '172.16.0.1',
    '172.18.0.3',
    '172.31.255.255',
    '192.168.1.1',
    'fc00::1',
    'fd12:3456:789a::1',
    // Link-local, where clouds keep their metadata.
    '169.254.169.254',
    'fe80::1',
    // Carrier NAT, multicast, reserved, documentation, benchmarking.
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '240.0.0.1',
    '192.0.2.10',
    '198.51.100.7',
    '203.0.113.9',
    '198.18.0.1',
    'ff02::1',
    '2001:db8::1',
    // An IPv4 address inside an IPv6 one, however it is wrapped.
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    '2002:7f00:1::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  ])('keeps the API away from %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['', 'example.com', '1.2.3', '999.1.1.1', 'fe80::1%eth0', '0x7f.0.0.1'])(
    'refuses what is not an address (%s)',
    (address) => {
      expect(isPublicAddress(address)).toBe(false);
    },
  );
});
