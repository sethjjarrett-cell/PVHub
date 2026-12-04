/* The user's own copies of the standards, kept in this browser's IndexedDB on this device.
 *
 * Nothing here is uploaded, committed or shared: PVhub is a static site with no server, and the
 * file is read from the user's disk and stored only in their browser so it need not be chosen
 * again next time. Clearing it is one button. If the browser refuses storage (private windows),
 * the copy works for the session and is simply not remembered. No React.
 */
const DB = "pvhub-standards", STORE = "pdfs";

function open() {
  return new Promise((res, rej) => {
    if (typeof indexedDB === "undefined") { rej(new Error("no IndexedDB")); return; }
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { res(out?.result ?? out); db.close(); };
    t.onerror = () => { rej(t.error); db.close(); };
  });
}
/* { name, size, bytes (ArrayBuffer), added } or null */
export async function getStandard(id) {
  try {
    const db = await open();
    return await new Promise((res) => {
      const r = db.transaction(STORE).objectStore(STORE).get(id);
      r.onsuccess = () => { res(r.result || null); db.close(); };
      r.onerror = () => { res(null); db.close(); };
    });
  } catch { return null; }
}
export async function putStandard(id, rec) {
  try { await tx("readwrite", (s) => s.put(rec, id)); return true; } catch { return false; }
}
export async function deleteStandard(id) {
  try { await tx("readwrite", (s) => s.delete(id)); return true; } catch { return false; }
}
