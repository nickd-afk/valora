// VALORA: schickt die Morgenmeldung verschlüsselt aufs iPhone (Web Push nach RFC 8291 und RFC 8292).
// Der Code aus der App liegt bei GitHub als Secret MELDE_CODE und wird hier nie ausgegeben.
import { readFile } from "node:fs/promises";
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

const b64 = b => Buffer.from(b).toString("base64url"), un64 = t => Buffer.from(t, "base64url");
const datum = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

export function leseCode(code) {
  let c; try { c = JSON.parse(un64(code.trim()).toString("utf8")); } catch { throw new Error("Der Code MELDE_CODE ist unvollständig. Bitte in der App einen neuen Code erstellen und ganz kopieren."); }
  if (!/^https:\/\//.test(c.e) || un64(c.p).length !== 65 || un64(c.a).length !== 16 || !c.x || !c.y || !c.d) throw new Error("Der Code MELDE_CODE ist ungültig. Bitte in der App einen neuen Code erstellen.");
  return c;
}
export function verschluessle(text, c) {
  const empfaenger = un64(c.p), eigener = createECDH("prime256v1"), oeffentlich = eigener.generateKeys(), salz = randomBytes(16);
  const ikm = hkdfSync("sha256", eigener.computeSecret(empfaenger), un64(c.a), Buffer.concat([Buffer.from("WebPush: info\0"), empfaenger, oeffentlich]), 32);
  const ableiten = (name, n) => Buffer.from(hkdfSync("sha256", ikm, salz, Buffer.from(`Content-Encoding: ${name}\0`), n));
  const s = createCipheriv("aes-128-gcm", ableiten("aes128gcm", 16), ableiten("nonce", 12));
  const inhalt = Buffer.concat([s.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), s.final(), s.getAuthTag()]);
  const kopf = Buffer.alloc(5); kopf.writeUInt32BE(4096, 0); kopf[4] = 65;
  return Buffer.concat([salz, kopf, oeffentlich, inhalt]);
}
export function ausweis(c, absender) {
  const teil = o => b64(JSON.stringify(o));
  const kopf = teil({ typ: "JWT", alg: "ES256" }) + "." + teil({ aud: new URL(c.e).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: absender });
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", x: c.x, y: c.y, d: c.d }, format: "jwk" });
  return `vapid t=${kopf}.${b64(sign("sha256", Buffer.from(kopf), { key, dsaEncoding: "ieee-p1363" }))}, k=${b64(Buffer.concat([Buffer.from([4]), un64(c.x), un64(c.y)]))}`;
}
export function baue(b, heute) {
  if (!b || b.datum !== heute) return { titel: "Heute kein neues Briefing", text: "Die Auswertung hat nicht geklappt. In VALORA steht noch das letzte Briefing." };
  return b.meldung || { titel: "Dein Briefing ist da", text: b.kurz };
}
// Wartezeit bis 7 Uhr deutscher Zeit; ist es schon später, sofort senden
export function bisSieben(jetzt = new Date()) {
  const [h, m, s] = jetzt.toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour12: false }).split(":").map(Number);
  return Math.max(0, 7 * 3600 - (h * 3600 + m * 60 + s));
}

async function start() {
  if (!process.env.MELDE_CODE) { console.log("Noch kein MELDE_CODE hinterlegt, es wird keine Meldung gesendet."); return; }
  const c = leseCode(process.env.MELDE_CODE);
  if (process.argv.includes("--um-sieben")) { const s = bisSieben(); console.log(`Warte ${Math.round(s / 60)} Minuten bis 7 Uhr.`); await new Promise(r => setTimeout(r, s * 1000)); }
  let b = null; try { b = JSON.parse((await readFile(new URL("../briefing.js", import.meta.url), "utf8")).match(/window\.BRIEFING = (\{[\s\S]*\});/)[1]); } catch { console.log("briefing.js nicht lesbar."); }
  const inhalt = verschluessle(JSON.stringify(baue(b, datum())), c), besitzer = (process.env.GITHUB_REPOSITORY || "nickd-afk/valora").split("/");
  for (let versuch = 1; ; versuch++) {
    let status = 0, grund = "";
    try {
      const a = await fetch(c.e, { method: "POST", body: inhalt, signal: AbortSignal.timeout(30000), headers: { TTL: "21600", Urgency: "high", Topic: "valora-morgen", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: ausweis(c, `https://${besitzer[0]}.github.io/${besitzer[1]}/`) } });
      if (a.ok) { console.log("Meldung gesendet."); return; }
      status = a.status; grund = (await a.text()).slice(0, 200);
    } catch (e) { grund = e.name; }
    if (status === 404 || status === 410) throw new Error("Das iPhone nimmt unter diesem Code keine Meldungen mehr an. Bitte in der App unter „7 Uhr“ einen neuen Code erstellen und bei GitHub ersetzen.");
    if (versuch >= 4 || (status >= 400 && status < 500 && status !== 429)) throw new Error(`Meldung nicht gesendet (Antwort ${status}): ${grund}`);
    await new Promise(r => setTimeout(r, versuch * Number(process.env.MELDE_PAUSE ?? 20000)));
  }
}
if (!process.env.VALORA_TEST) start().catch(e => { console.error("ABBRUCH: " + e.message); process.exitCode = 1; });
