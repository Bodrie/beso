import { BlockList, isIP } from 'node:net';

/**
 * Which addresses the API may connect to when a member's link sends it somewhere (ADR 0024):
 * the public internet and nothing else. Everything a machine can reach that the internet
 * cannot is refused: itself, the private networks around it (the compose network, the home
 * LAN), link-local addresses (where clouds keep their metadata), carrier NAT, and every
 * range set aside for documentation, tests or the future.
 */
const NOT_PUBLIC_V4: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private (docker's default networks)
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relays
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];

/**
 * IPv6 is judged the other way round: public means global unicast (`2000::/3`), which already
 * leaves out loopback, unique-local, link-local, multicast and every form that carries an IPv4
 * address inside (`::ffff:a.b.c.d`, NAT64). Inside it, these are not for us either.
 */
const GLOBAL_V6: readonly [string, number] = ['2000::', 3];
const NOT_PUBLIC_V6: readonly [string, number][] = [
  ['2001::', 23], // protocol assignments, Teredo among them (an IPv4 address inside)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (an IPv4 address inside)
  ['3fff::', 20], // documentation
];

const blockedV4 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_V4) blockedV4.addSubnet(network, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet(GLOBAL_V6[0], GLOBAL_V6[1], 'ipv6');
const blockedV6 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_V6) blockedV6.addSubnet(network, prefix, 'ipv6');

/** Whether `address` (an IP address as text) is on the public internet. Anything else is not. */
export function isPublicAddress(address: string): boolean {
  try {
    const family = isIP(address);
    if (family === 4) return !blockedV4.check(address, 'ipv4');
    if (family === 6) return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
    return false;
  } catch {
    // A form the list cannot read (a zone id, say) is not one we connect to.
    return false;
  }
}
