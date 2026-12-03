# v20 — Volume FULL (ENOSPC) + session logout fix (2026-12-03)

## Logs mein kya tha
`ENOSPC: no space left on device` — Railway volume (/data) bhar gaya. Is se:
- naye user ki pairing fail ("Pair error: ENOSPC"),
- creds.json / keys aadhi likhi reh jati thin (Baileys file TRUNCATE karke likhta hai),
- 401 aane par session ka backup copy + rename bhi fail, aur number ActiveNumber se hat kar band ho jata tha.

## Ab kya hai
1. **lib/disk-guard.js** — boot par + har 5 min free check. <150 MB halki, <60 MB darmiyani, <25 MB emergency safai.
   Kabhi delete nahi: creds.json, creds.json.bak, pre-key-*, app-state-sync-*.
   Hat-ta hai: purani quarantine dirs, adhoori (orphan) pairing dirs, tmp/corrupt files, vo-cache, purani sender-key/session files.
   Har session ka cap (env `SESSION_MAX_MB`, warna volume ke hisaab se 8-100 MB): 1000+ groups wale account ke sender-key files sab se purani pehle.
   Disk usage ab asli (blocks) gina jata hai, sirf file size nahi.
2. **lib/safe-auth-state.js** — creds/keys atomic (tmp + rename). Disk full par purani file salamat, safai hoti hai, retry hota hai,
   aur na likhi jaye to RAM mein rakhi jati hain (socket nahi tootta) aur har 20s dobara likhi jati hain.
3. **401 logic** — pehle 1 ya 2 baar 401 aane par session quarantine ho jata tha. Ab:
   - 401 par kuch delete/rename nahi; 30s phir 60s baad wahi creds se dobara connect (verify),
   - 3 lagatar 401 + disk theek = tab hi asli logout (quarantine, creds backup rehta hai),
   - WhatsApp ka `device_removed` signal = foran asli logout,
   - disk full ho to wo 401 gina hi nahi jata.
   - Asli logout ke baad bot us number ko dobara connect nahi karta; user dobara pair kare to fresh pairing.
   - Kisi bhi aur wajah se (network, 440, 403, 405, 500...) session kabhi inactive/delete nahi hota — hamesha retry, mahine baad bhi.
4. **Pairing se pehle** 25 MB khali karne ki koshish; phir bhi <3 MB ho to saaf message (HTTP 507) aur log mein volume ki tasveer.
5. **Panel / diag**: `GET /api/panel/disk` aur `POST /api/panel/disk/clean?level=1|2|3` (header `x-panel-token`),
   `/api/diag` mein `disk`, `count401`, `logoutConfirmed`, `quarantinedSessions`.

## Deploy ke baad logs mein dekho
- `💾 Volume: free X/Y MB | live sessions ... | quarantine ... | top: ...` — kis cheez ne volume bhara.
- `🧹 disk-guard L1 ...` — kitna saaf hua.
- Agar free hamesha <25 MB rahe: Railway > Volume ka size barhao (0.5 GB bohat kam hai).

Tests: `node scripts/disk-guard.test.js` aur `node scripts/pair10-quarantine.test.js`.
