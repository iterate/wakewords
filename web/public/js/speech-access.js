// Visibility is a convenience. The app verifies every operation again.
export async function speechTools() {
  try {
    const r=await fetch("/api/owner/me",{credentials:"same-origin",cache:"no-store",redirect:"error"});
    return r.ok && (await r.json()).speechTools===true;
  } catch { return false; }
}
