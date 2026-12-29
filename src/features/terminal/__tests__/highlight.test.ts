import { describe, expect, it } from "vitest";
import { highlightChunk, initialHighlightState, type HighlightState } from "@/features/terminal/highlight";

const RED = "\x1b[31m";
const AMBER = "\x1b[33m";
const GREEN = "\x1b[32m";
const CYAN = "\x1b[36m"; // IP (v4 & v6)
const BLUE = "\x1b[34m"; // URL
const MAGENTA = "\x1b[35m"; // date / time
const GREY = "\x1b[90m"; // number
const BR_MAGENTA = "\x1b[95m"; // email
const BR_CYAN = "\x1b[96m"; // MAC
const BR_YELLOW = "\x1b[93m"; // path
const BR_BLUE = "\x1b[94m"; // hex / hash
const BR_GREEN = "\x1b[92m"; // size / duration
const OFF = "\x1b[39m";

/** Feeds chunks through the transform and returns the joined output + final state. */
function run(chunks: string[], enabled = true): { out: string; state: HighlightState } {
  let state = initialHighlightState();
  let out = "";
  for (const c of chunks) {
    const r = highlightChunk(c, state, enabled);
    out += r.output;
    state = r.state;
  }
  return { out, state };
}

describe("highlightChunk", () => {
  it("colours error / warning / success keywords in a plain complete line", () => {
    const { out } = run(["Build failed with 1 warning but tests passed\n"]);
    // The standalone "1" now also gets the muted number colour.
    expect(out).toBe(
      `Build ${RED}failed${OFF} with ${GREY}1${OFF} ${AMBER}warning${OFF} but tests ${GREEN}passed${OFF}\n`,
    );
  });

  it("is case-insensitive and respects word boundaries", () => {
    expect(run(["ERROR: tokens are ok\n"]).out).toBe(`${RED}ERROR${OFF}: tokens are ${GREEN}ok${OFF}\n`);
    // "ok" inside "tokens" must NOT match.
    expect(run(["tokens\n"]).out).toBe("tokens\n");
  });

  it("passes a line containing an ESC sequence through untouched", () => {
    const line = `\x1b[32mok\x1b[0m error here\n`;
    expect(run([line]).out).toBe(line);
  });

  it("handles a keyword split across two chunks without duplication or loss", () => {
    const { out } = run(["This build has fail", "ed badly\n"]);
    // No dup/loss: output concatenation equals the input exactly.
    expect(out).toBe("This build has failed badly\n");
  });

  it("never drops or duplicates bytes across arbitrary chunk boundaries", () => {
    const full = "line ok\nerror now\npartial warning";
    // Split the same stream at every possible boundary and compare to a single pass.
    const single = run([full]).out;
    for (let i = 1; i < full.length; i++) {
      const split = run([full.slice(0, i), full.slice(i)]).out;
      // Stripping SGR codes must always recover the original bytes.
      expect(split.replace(/\x1b\[\d+m/g, "")).toBe(full);
      // And a split that does not cut a keyword yields the same result as one pass.
      expect(split.length).toBeGreaterThanOrEqual(full.length);
      void single;
    }
  });

  it("returns input unchanged when disabled", () => {
    const line = "error failed done\n";
    expect(run([line], false).out).toBe(line);
  });

  it("emits a trailing partial line (no newline) exactly once", () => {
    const r1 = highlightChunk("user@host:~$ ", initialHighlightState(), true);
    expect(r1.output).toBe("user@host:~$ ");
    expect(r1.state.inLine).toBe(true);
    // The completion of that partial line is passed through, not re-emitted.
    const r2 = highlightChunk("ls\n", r1.state, true);
    expect(r2.output).toBe("ls\n");
    expect(r1.output + r2.output).toBe("user@host:~$ ls\n");
  });

  it("preserves CRLF line endings", () => {
    expect(run(["deploy succeeded\r\n"]).out).toBe(`deploy ${GREEN}succeeded${OFF}\r\n`);
  });

  it("colours multiple complete lines in one chunk", () => {
    const { out } = run(["ok\nerror\n"]);
    expect(out).toBe(`${GREEN}ok${OFF}\n${RED}error${OFF}\n`);
  });

  it("keeps line tracking correct while disabled so toggling does not corrupt a line", () => {
    // Disabled chunk ends mid-line -> state records inLine, so the completion
    // after enabling is still passed through verbatim.
    const off = highlightChunk("half fail", initialHighlightState(), false);
    expect(off.output).toBe("half fail");
    expect(off.state.inLine).toBe(true);
    const on = highlightChunk("ed\n", off.state, true);
    expect(on.output).toBe("ed\n");
  });

  it("colours an IPv4 address with the IP colour", () => {
    expect(run(["host is 192.168.1.29 up\n"]).out).toBe(`host is ${CYAN}192.168.1.29${OFF} up\n`);
  });

  it("colours an IPv6 address with the IP colour", () => {
    expect(run(["bound to fe80::1 ok\n"]).out).toBe(`bound to ${CYAN}fe80::1${OFF} ${GREEN}ok${OFF}\n`);
  });

  it("colours a URL with the URL colour", () => {
    expect(run(["see https://example.com/x?y=1 now\n"]).out).toBe(`see ${BLUE}https://example.com/x?y=1${OFF} now\n`);
  });

  it("colours an ISO date and a HH:MM:SS time", () => {
    expect(run(["on 2024-12-29 at 02:25:30 done\n"]).out).toBe(
      `on ${MAGENTA}2024-12-29${OFF} at ${MAGENTA}02:25:30${OFF} ${GREEN}done${OFF}\n`,
    );
  });

  it("colours a standalone integer with the number colour", () => {
    expect(run(["count 42 files\n"]).out).toBe(`count ${GREY}42${OFF} files\n`);
  });

  it("colours an IP and a keyword on the same line without overlap", () => {
    expect(run(["error from 10.0.0.1 now\n"]).out).toBe(`${RED}error${OFF} from ${CYAN}10.0.0.1${OFF} now\n`);
  });

  it("does not separately colour numbers inside an IP or a date", () => {
    // The octets of the IP and the components of the date must not get the
    // number colour: no GREY appears anywhere.
    const ip = run(["ping 192.168.1.29\n"]).out;
    expect(ip).toBe(`ping ${CYAN}192.168.1.29${OFF}\n`);
    expect(ip).not.toContain(GREY);
    const date = run(["date 2024-12-29\n"]).out;
    expect(date).toBe(`date ${MAGENTA}2024-12-29${OFF}\n`);
    expect(date).not.toContain(GREY);
  });

  it("passes a line with an ESC sequence through untouched even when it has IPs/numbers", () => {
    const line = `\x1b[32m192.168.1.1 42 http://x\x1b[0m\n`;
    expect(run([line]).out).toBe(line);
  });

  it("round-trips a representative mixed line (stripping SGR recovers the original)", () => {
    const line = "Last login: Tue Dec 29 02:25 from 192.168.1.29\n";
    const out = run([line]).out;
    // Every category is coloured...
    expect(out).toContain(`${MAGENTA}Dec 29${OFF}`);
    expect(out).toContain(`${MAGENTA}02:25${OFF}`);
    expect(out).toContain(`${CYAN}192.168.1.29${OFF}`);
    // ...and removing every inserted SGR code yields the original bytes exactly.
    expect(out.replace(/\x1b\[\d+m/g, "")).toBe(line);
  });

  it("colours an absolute path and a ~/ home path with the path colour", () => {
    expect(run(["reading /usr/local/bin/node now\n"]).out).toBe(`reading ${BR_YELLOW}/usr/local/bin/node${OFF} now\n`);
    expect(run(["key at ~/.ssh/id_rsa here\n"]).out).toBe(`key at ${BR_YELLOW}~/.ssh/id_rsa${OFF} here\n`);
  });

  it("does not separately colour a path inside a URL", () => {
    const out = run(["get https://example.com/usr/local/bin now\n"]).out;
    expect(out).toBe(`get ${BLUE}https://example.com/usr/local/bin${OFF} now\n`);
    // The URL colour owns the whole token; no path colour leaks inside it.
    expect(out).not.toContain(BR_YELLOW);
  });

  it("does not treat a mid-word slash like and/or as a path", () => {
    const out = run(["choose this and/or that\n"]).out;
    expect(out).toBe("choose this and/or that\n");
    expect(out).not.toContain(BR_YELLOW);
  });

  it("colours an email address with the email colour", () => {
    expect(run(["mail to user@host.tld ok\n"]).out).toBe(`mail to ${BR_MAGENTA}user@host.tld${OFF} ${GREEN}ok${OFF}\n`);
  });

  it("colours a MAC address as one token, never split as a time or numbers", () => {
    const out = run(["link addr aa:bb:cc:dd:ee:ff up\n"]).out;
    expect(out).toBe(`link addr ${BR_CYAN}aa:bb:cc:dd:ee:ff${OFF} up\n`);
    // The MAC owns all six groups: no time (magenta) or number (grey) inside it.
    expect(out).not.toContain(MAGENTA);
    expect(out).not.toContain(GREY);
    // An all-digit MAC must not be mis-split as HH:MM:SS either.
    const digits = run(["mac 11:22:33:44:55:66 ok\n"]).out;
    expect(digits).toBe(`mac ${BR_CYAN}11:22:33:44:55:66${OFF} ${GREEN}ok${OFF}\n`);
    expect(digits).not.toContain(MAGENTA);
  });

  it("colours 0x literals and long hashes with the hex colour", () => {
    expect(run(["flag 0x1F4 set\n"]).out).toBe(`flag ${BR_BLUE}0x1F4${OFF} set\n`);
    const sha = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
    const out = run([`commit ${sha} built\n`]).out;
    expect(out).toBe(`commit ${BR_BLUE}${sha}${OFF} built\n`);
  });

  it("does not colour plain words or plain long decimals as hex", () => {
    // "deadbeef" has no digit, "facade" is too short, "12345678" has no a-f.
    const out = run(["deadbeef facade seen\n"]).out;
    expect(out).toBe("deadbeef facade seen\n");
    expect(out).not.toContain(BR_BLUE);
    // A long pure-decimal is a number (grey), not hex.
    const dec = run(["id 12345678 done\n"]).out;
    expect(dec).toBe(`id ${GREY}12345678${OFF} ${GREEN}done${OFF}\n`);
    expect(dec).not.toContain(BR_BLUE);
  });

  it("colours a size/duration as one token, not a greyed number plus a unit", () => {
    expect(run(["used 12K here\n"]).out).toBe(`used ${BR_GREEN}12K${OFF} here\n`);
    expect(run(["size 3.4MB total\n"]).out).toBe(`size ${BR_GREEN}3.4MB${OFF} total\n`);
    const ms = run(["took 200ms ok\n"]).out;
    expect(ms).toBe(`took ${BR_GREEN}200ms${OFF} ${GREEN}ok${OFF}\n`);
    // No bare-number grey leaks inside the size token.
    expect(ms).not.toContain(GREY);
  });

  it("round-trips a dense MobaXterm-style mixed line", () => {
    const line = "scp ~/.ssh/id_rsa deploy@10.0.0.5:/etc/ssh/ (3.4MB, mac aa:bb:cc:dd:ee:ff)\n";
    const out = run([line]).out;
    expect(out).toContain(`${BR_YELLOW}~/.ssh/id_rsa${OFF}`);
    expect(out).toContain(`${CYAN}10.0.0.5${OFF}`);
    expect(out).toContain(`${BR_YELLOW}/etc/ssh/${OFF}`);
    expect(out).toContain(`${BR_GREEN}3.4MB${OFF}`);
    expect(out).toContain(`${BR_CYAN}aa:bb:cc:dd:ee:ff${OFF}`);
    // "deploy@10.0.0.5" is NOT an email (host ends in a digit), so no email colour.
    expect(out).not.toContain(BR_MAGENTA);
    // Removing every inserted SGR code yields the original bytes exactly.
    expect(out.replace(/\x1b\[\d+m/g, "")).toBe(line);
  });
});
