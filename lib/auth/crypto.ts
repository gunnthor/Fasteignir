// Password hashing (scrypt) and random tokens. Node built-ins only.
import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

const scrypt = (
  password: string,
  salt: Buffer,
  len: number,
  o: ScryptOptions,
) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, len, o, (e, key) =>
      e ? reject(e) : resolve(key),
    ),
  );

// N = 2^15 uses 32 MiB per hash: slow for guessing, fine for a few sign-ins.
const N = 32768,
  R = 8,
  P = 1,
  LEN = 32;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFC"), salt, LEN, {
    N,
    r: R,
    p: P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string | null) {
  const parts = stored?.split("$") ?? [];
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    // Spend comparable time when there is no hash, so timing does not reveal accounts.
    await hashPassword(password);
    return false;
  }
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64url");
  const key = await scrypt(
    password.normalize("NFC"),
    Buffer.from(salt, "base64url"),
    expected.length,
    {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    },
  );
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256 = (s: string) =>
  createHash("sha256").update(s).digest("hex");

// Passwords: at least 10 characters; nothing else is imposed (NIST 800-63B).
export function passwordProblem(
  password: string,
  email?: string,
): string | null {
  if (password.length < 10) return "Lykilorð þarf að vera minnst 10 stafir.";
  if (password.length > 200) return "Lykilorð má mest vera 200 stafir.";
  if (
    email &&
    password.toLocaleLowerCase("is") === email.toLocaleLowerCase("is")
  )
    return "Lykilorð má ekki vera netfangið.";
  return null;
}
