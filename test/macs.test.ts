import assert from "node:assert/strict";
import { test } from "node:test";
import type { NetworkInterfaceInfo } from "node:os";
import { currentMacs, MAX_MACS, mergeMacs, normalizeMac, wakeable } from "../src/macs";

const nic = (mac: string, internal = false) => [{ address: "192.168.1.5", netmask: "255.255.255.0", family: "IPv4", mac, internal, cidr: null }] as NetworkInterfaceInfo[];

test("normalizeMac: dashes and upper case, nothing else", () => {
  assert.equal(normalizeMac("A4-BB-6D-01-02-0F"), "a4:bb:6d:01:02:0f");
  assert.equal(normalizeMac("a4:bb:6d:01:02"), undefined);
  assert.equal(normalizeMac("zz:bb:6d:01:02:0f"), undefined);
});

test("wakeable: real adapters only", () => {
  assert.ok(wakeable("a4:bb:6d:01:02:0f"));
  for (const m of ["00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "01:00:5e:00:00:01" /* multicast */, "a6:bb:6d:01:02:0f" /* random Wi-Fi */, "00:15:5d:01:02:03" /* Hyper-V */, "00:0c:29:57:8b:e6" /* VMware */, "08:00:27:aa:bb:cc" /* VirtualBox */]) {
    assert.equal(wakeable(m), false, m);
  }
});

test("currentMacs: Ethernet and Wi-Fi, not loopback, VPNs or virtual switches", () => {
  const macs = currentMacs({
    Ethernet: nic("A4-BB-6D-01-02-0F"),
    "Wi-Fi": nic("3c:21:9c:44:55:66"),
    "Loopback Pseudo-Interface 1": nic("00:00:00:00:00:00", true),
    Tailscale: nic("00:00:00:00:00:00"),
    "vEthernet (Default Switch)": nic("00:15:5d:aa:bb:cc"),
    "Ethernet 2": nic("a4:bb:6d:01:02:0f"), // same adapter listed twice
  });
  assert.deepEqual(macs, ["a4:bb:6d:01:02:0f", "3c:21:9c:44:55:66"]);
});

test("mergeMacs: up now first, remembered ones kept, at most 8, junk dropped", () => {
  assert.deepEqual(mergeMacs(["3c:21:9c:44:55:66"], ["a4:bb:6d:01:02:0f", "3c:21:9c:44:55:66", "bad", "00:00:00:00:00:00"]), ["3c:21:9c:44:55:66", "a4:bb:6d:01:02:0f"]);
  const many = Array.from({ length: 12 }, (_, i) => `a4:bb:6d:01:02:${i.toString(16).padStart(2, "0")}`);
  assert.equal(mergeMacs([], many).length, MAX_MACS);
  assert.deepEqual(mergeMacs([], undefined), []);
});
