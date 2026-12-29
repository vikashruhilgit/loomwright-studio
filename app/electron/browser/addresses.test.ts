import { describe, expect, it, vi } from "vitest";
import { LOOKUP_MS, createVet, isPublicAddress, ownNetworks, refuseAddress } from "./addresses";

const none = ownNetworks({});

describe("which addresses are the public internet", () => {
  it.each(["8.8.8.8", "93.184.215.14", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700::1111", "2a00:1450::1", "64:ff9b::808:808"])("%s is", (address) => {
    expect(isPublicAddress(address, none)).toBe(true);
  });
  it.each([
    "127.0.0.1", "127.9.9.9", "0.0.0.0", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "192.0.0.1",
    "::1", "::", "fe80::1", "fe80::1%en0", "fc00::1", "fd12::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::127.0.0.1", "2001:db8::1", "2001::1", "2002:7f00:1::1",
    "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b::192.168.0.1", "not an address", "",
  ])("%s is not", (address) => {
    expect(isPublicAddress(address, none)).toBe(false);
  });

  it("this Mac's own public addresses, and its neighbours', are not", () => {
    const at = (address: string, cidr: string, family: "IPv4" | "IPv6") => ({ address, cidr, family, netmask: "", mac: "", internal: false, scopeid: 0 }) as never;
    const own = ownNetworks({ en0: [at("2a01:4b00:1:2::10", "2a01:4b00:1:2::10/64", "IPv6"), at("81.2.69.160", "81.2.69.160/24", "IPv4")], utun0: [at("9.9.9.9", "9.9.9.9/1", "IPv4")] });
    for (const address of ["2a01:4b00:1:2::10", "2a01:4b00:1:2::99", "81.2.69.161", "9.9.9.9"]) expect(isPublicAddress(address, own), address).toBe(false);
    // A tunnel that claims half the internet is not a neighbourhood.
    for (const address of ["2a01:4b00:1:3::10", "81.2.70.1", "8.8.8.8"]) expect(isPublicAddress(address, own), address).toBe(true);
  });
});

describe("what an address alone settles", () => {
  it.each(["file:///etc/passwd", "ftp://example.com/", "javascript:alert(1)", "data:text/html,x", "blob:https://example.com/1", "chrome://gpu", "about:blank", "ws://example.com", "mailto:a@b.c", "example.com", ""])("%s is not the web", (address) => {
    expect(refuseAddress(address)).toBe("not-web");
  });
  it.each(["http://2130706433/", "http://0177.0.0.1/", "http://0x7f.1/", "http://127.1/", "http://[::1]/", "http://[::ffff:7f00:1]/", "http://localhost/", "http://LOCALHOST./", "http://a.localhost/", "http://nas.local/", "http://①②⑦.0.0.1/"])("%s is this Mac or its network", (address) => {
    expect(refuseAddress(address)).toBe("private-address");
  });
  it("a name and password in the address is refused, an ordinary address is not", () => {
    expect(refuseAddress("https://example.com@evil.example/")).toBe("site-password");
    expect(refuseAddress("https://example.com:8443/a?b#c")).toBeUndefined();
  });
});

describe("what a name resolves to", () => {
  const answers = (...addresses: string[]) => createVet(async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
  it("passes on exactly the judged addresses", async () => {
    expect(await answers("8.8.8.8", "2606:4700::1111")("example.com", 443)).toEqual({ ok: true, port: 443, addresses: [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1111", family: 6 }] });
  });
  it("refuses a name with even one private answer, and one with none", async () => {
    expect(await answers("8.8.8.8", "127.0.0.1")("example.com", 80)).toEqual({ ok: false, reason: "private-address" });
    expect(await answers()("example.com", 80)).toEqual({ ok: false, reason: "not-found" });
    expect(await createVet(async () => Promise.reject(new Error("ENOTFOUND example.com")))("example.com", 80)).toEqual({ ok: false, reason: "not-found" });
  });
  it("doesn't wait for a name without end, and doesn't use an answer that comes too late", async () => {
    vi.useFakeTimers();
    try {
      let answer: (addresses: { address: string; family: number }[]) => void = () => undefined;
      const told = vi.fn();
      void createVet(() => new Promise((done) => (answer = done)))("example.com", 80).then(told);
      await vi.advanceTimersByTimeAsync(LOOKUP_MS - 1);
      expect(told).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(told).toHaveBeenCalledWith({ ok: false, reason: "not-found" });
      answer([{ address: "8.8.8.8", family: 4 }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(told).toHaveBeenCalledTimes(1);
      // One that comes in time leaves no timer behind.
      await answers("8.8.8.8")("example.com", 80);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("judges a bare IP address without looking it up", async () => {
    const lookup = vi.fn();
    expect(await createVet(lookup)("[::1]", 80)).toEqual({ ok: false, reason: "private-address" });
    expect(lookup).not.toHaveBeenCalled();
  });
});
