// "Connect Telegram": a one-time code whose hash the owner signs on chain.

/** 16 random bytes as base64url: 22 characters, fits Telegram's /start payload. */
export function newLinkCode(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let s = "";
  for (const b of rand(16)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** t.me deep link; the bot sees "/start <code>". */
export function telegramUrl(bot: string, code: string): string {
  const name = bot.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//, "");
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name)) throw new Error("that is not a Telegram bot username");
  return `https://t.me/${name}?start=${code}`;
}

// The code waits in this browser until the owner (or the council) has signed its hash.
const key = (vault: string) => `fisc.telegram.${vault}`;
export const savePending = (vault: string, code: string) => localStorage.setItem(key(vault), code);
export const loadPending = (vault: string) => localStorage.getItem(key(vault));
export const clearPending = (vault: string) => localStorage.removeItem(key(vault));
