/**
 * Lebendiger Adventskalender – Datenquelle mit Adressschutz
 *
 * Liest das erste Tabellenblatt (Spalten: Tag, Gastgeber, Ortsteil, Adresse, Notiz)
 * und gibt es als JSON an die Webseite.
 *  - Ohne Passwort: alles AUSSER der Spalte "Adresse".
 *  - Mit richtigem Passwort (?pw=...): zusätzlich die Adressen und ein Zugangsschlüssel.
 *  - Mit gültigem Zugangsschlüssel (?t=...): ebenfalls die Adressen.
 *
 * Der Zugangsschlüssel wird aus dem Passwort und einem geheimen Zufallswert
 * berechnet. Der Browser merkt sich nur diesen Schlüssel, nicht das Passwort.
 * Wer schon einmal freigeschaltet hat, ist von der Sperre nach Fehlversuchen
 * nicht betroffen. Wird das Passwort geändert, werden alle Schlüssel ungültig.
 *
 * Einrichtung siehe README, Abschnitt "Adressen schützen".
 * Das Passwort steht NICHT hier im Code, sondern unter
 * Projekteinstellungen → Script-Eigenschaften → PASSWORT.
 * Die Eigenschaft SCHLUESSEL legt das Script beim ersten Aufruf selbst an.
 */

const MAX_FAILS = 10;          // so viele falsche Versuche ...
const LOCK_SECONDS = 600;      // ... innerhalb von 10 Minuten, danach 10 Minuten Sperre
const WRONG_DELAY_MS = 800;    // Wartezeit nach jedem falschen Versuch

function doGet(e) {
  const p = (e && e.parameter) || {};
  const pw = String(p.pw || "").trim();
  const token = String(p.t || "").trim();
  const props = PropertiesService.getScriptProperties();
  const expected = String(props.getProperty("PASSWORT") || "").trim();

  const result = { ok: true, unlocked: false, wrongPassword: false, locked: false, busy: false, tokenInvalid: false };

  if (expected && token) {
    // Zugangsschlüssel: lang und zufällig, kann nicht erraten werden, darum ohne Sperre
    if (safeEqual(token, tokenFor(expected, props))) {
      result.unlocked = true;
    } else {
      result.tokenInvalid = true;   // z. B. weil das Passwort geändert wurde
    }
  }

  if (!result.unlocked && pw) {
    checkPassword(pw, expected, props, result);
  }

  if (result.unlocked && expected) result.token = tokenFor(expected, props);
  result.days = readDays(result.unlocked);
  return json(result);
}

// Prüft ein eingegebenes Passwort. Die Script-Sperre sorgt dafür, dass immer nur
// ein Versuch gleichzeitig geprüft wird. So lässt sich der Zähler nicht mit vielen
// gleichzeitigen Anfragen umgehen, und Durchprobieren ist auf etwa einen Versuch
// pro Sekunde gebremst.
function checkPassword(pw, expected, props, result) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    result.busy = true;
    return;
  }
  try {
    const cache = CacheService.getScriptCache();
    const fails = Number(cache.get("fails") || 0);
    if (fails >= MAX_FAILS) {
      // Gesperrt: kein Passwort wird geprüft, auch nicht das richtige.
      // Die Sperre läuft LOCK_SECONDS nach dem letzten Fehlversuch ab.
      result.locked = true;
      Utilities.sleep(WRONG_DELAY_MS);
    } else if (expected && safeEqual(pw.toLowerCase(), expected.toLowerCase())) {
      result.unlocked = true;
    } else {
      result.wrongPassword = true;
      cache.put("fails", String(fails + 1), LOCK_SECONDS);
      result.locked = fails + 1 >= MAX_FAILS;
      Utilities.sleep(WRONG_DELAY_MS);   // bremst Durchprobieren (bei gehaltener Sperre)
    }
  } finally {
    lock.releaseLock();
  }
}

// Zugangsschlüssel = HMAC-SHA256(geheimer Zufallswert, Passwort)
function tokenFor(expected, props) {
  const bytes = Utilities.computeHmacSha256Signature(expected.toLowerCase(), secretKey(props));
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, "");
}

function secretKey(props) {
  let key = props.getProperty("SCHLUESSEL");
  if (key) return key;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    key = props.getProperty("SCHLUESSEL");
    if (!key) {
      key = Utilities.getUuid() + Utilities.getUuid();
      props.setProperty("SCHLUESSEL", key);
    }
    return key;
  } finally {
    lock.releaseLock();
  }
}

// Vergleich ohne frühen Abbruch
function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function readDays(withAddress) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  const rows = sheet.getDataRange().getDisplayValues();
  const header = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
  const col = function (name) { return header.indexOf(name); };
  const iDay = col("tag"), iHost = col("gastgeber"), iArea = col("ortsteil"), iAddr = col("adresse"), iNote = col("notiz");
  const cell = function (r, i) { return i >= 0 ? String(r[i] || "").trim() : ""; };

  const days = [];
  rows.slice(1).forEach(function (r) {
    const day = parseInt(r[iDay], 10);
    if (!(day >= 1 && day <= 24)) return;   // 24 = Heiligabend (Krippenspiele)
    const entry = { day: day, host: cell(r, iHost), area: cell(r, iArea), note: cell(r, iNote) };
    if (withAddress) entry.address = cell(r, iAddr);
    days.push(entry);
  });
  return days;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
