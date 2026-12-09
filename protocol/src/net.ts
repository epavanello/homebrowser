/**
 * Which addresses count as the public internet. Shared by the daemon (files a script uploads)
 * and the relay (files an agent stages for upload): both fetch URLs given by someone else, and
 * neither may be pointed at a loopback, private, link-local, CGNAT, multicast or reserved
 * address (SSRF). Node only: not for browser bundles.
 */
import { BlockList, isIP } from 'node:net';

const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const) {
	blockedV4.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
	['::', 128],
	['::1', 128],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['fec0::', 10],
	['ff00::', 8]
] as const) {
	blockedV6.addSubnet(network, prefix, 'ipv6');
}

/** Whether an IP address is on the public internet (IPv4-mapped IPv6 is judged as IPv4) */
export function isPublicAddress(address: string): boolean {
	const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
	if (dotted) return isPublicAddress(dotted[1]!);
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
	if (hex) {
		const [high, low] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
		return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
	}
	const family = isIP(address);
	if (family === 4) return !blockedV4.check(address, 'ipv4');
	if (family === 6) return !blockedV6.check(address, 'ipv6');
	return false;
}

/** Host names that never mean the public internet, whatever they resolve to */
export function isLocalHostname(host: string): boolean {
	const name = host.toLowerCase().replace(/\.$/, '');
	return name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local');
}
