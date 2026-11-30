// Wake-on-LAN (box 0.39.0): the MACs this PC reports in hello.wake. Every physical adapter,
// wired and Wi-Fi (the box sends the magic packet to all of them, so the app needn't know which
// one can wake the PC), remembered across runs: Node lists only adapters that are up, and an
// Ethernet port unplugged today still wakes the PC tomorrow. No Electron imports (unit-tested).

import type { NetworkInterfaceInfo } from "node:os";

export const MAX_MACS = 8;

// Virtual adapters (they never wake this PC): by vendor prefix, then by adapter name.
const VIRTUAL_OUI = ["00:15:5d" /* Hyper-V */, "00:50:56", "00:0c:29", "00:05:69", "00:1c:14" /* VMware */, "08:00:27", "0a:00:27" /* VirtualBox */, "00:1c:42" /* Parallels */, "00:16:3e" /* Xen */, "52:54:00" /* QEMU/KVM */];
const VIRTUAL_NAME = /vethernet|hyper-v|vmware|virtualbox|vbox|loopback|pseudo|tailscale|zerotier|wireguard|openvpn|tap-|tun|wsl|docker|vpn|bluetooth|teredo|isatap/i;

export function normalizeMac(mac: string): string | undefined {
  const m = mac.trim().toLowerCase().replace(/-/g, ":");
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m) ? m : undefined;
}

/** A MAC a magic packet can wake: not all-zero or broadcast, not multicast, not locally administered (random/virtual), not a VM's. */
export function wakeable(mac: string): boolean {
  if (mac === "00:00:00:00:00:00" || mac === "ff:ff:ff:ff:ff:ff") return false;
  const first = parseInt(mac.slice(0, 2), 16);
  if (first & 0x01 || first & 0x02) return false;
  return !VIRTUAL_OUI.includes(mac.slice(0, 8));
}

/** The physical adapters' MACs up right now (os.networkInterfaces()). */
export function currentMacs(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs?.length || VIRTUAL_NAME.test(name) || addrs.some((a) => a.internal)) continue;
    const mac = normalizeMac(addrs[0].mac);
    if (mac && wakeable(mac) && !out.includes(mac)) out.push(mac);
  }
  return out;
}

/** What to report and remember: the ones up now first, then the remembered ones, at most 8. */
export function mergeMacs(now: string[], remembered: string[] = []): string[] {
  const all = [...now, ...remembered.map((m) => normalizeMac(m)).filter((m): m is string => Boolean(m && wakeable(m)))];
  return [...new Set(all)].slice(0, MAX_MACS);
}
