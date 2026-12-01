# Railway fix (sessions redeploy par na udein)
1. Railway > service > Volumes: ek volume lagao (mount path koi bhi, e.g. /data). Variable set karne ki zaroorat nahi.
2. Deploy ke baad Logs mein "💾 Volume mila: ..." line aani chahiye. "Volume nahi laga" aaye to volume attach nahi hai.
3. Is update ke baad har user ko EK baar dobara pair karna hoga; uske baad redeploy par connected rehte hain.

# Pair code "could not link device" (WhatsApp change, 28 Jul 2026)
Baileys rc14 mein companion_reg_refresh handler nahi tha. scripts/patch-baileys.js (Dockerfile mein chalti hai) wo fix laga deti hai.
Build logs mein "[patch-baileys] ... patched" dikhna chahiye.
