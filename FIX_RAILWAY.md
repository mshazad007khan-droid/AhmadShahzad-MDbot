# Railway fix (sessions redeploy par na udein)
1. Railway > service > Volumes: ek volume lagao (mount path koi bhi, e.g. /data). Variable set karne ki zaroorat nahi.
2. Deploy ke baad Logs mein "💾 Volume mila: ..." line aani chahiye. "Volume nahi laga" aaye to volume attach nahi hai.
3. Is update ke baad har user ko EK baar dobara pair karna hoga; uske baad redeploy par connected rehte hain.
