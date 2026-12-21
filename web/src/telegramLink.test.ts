import { test } from "node:test";
import assert from "node:assert/strict";
import { hex, newLinkCode, sha256, telegramUrl } from "./telegramLink.ts";

test("link codes are 22 url-safe characters and differ each time", () => {
  const a = newLinkCode(), b = newLinkCode();
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a, b);
});

test("the hash matches what the bot computes (sha256 of the code)", async () => {
  assert.equal(hex(await sha256("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("the Telegram link accepts @name or a t.me link, and refuses junk", () => {
  assert.equal(telegramUrl("@FiscGuardBot", "x".repeat(22)), `https://t.me/FiscGuardBot?start=${"x".repeat(22)}`);
  assert.equal(telegramUrl("https://t.me/FiscGuardBot", "c"), "https://t.me/FiscGuardBot?start=c");
  assert.throws(() => telegramUrl("not a bot!", "c"));
});
