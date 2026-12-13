# v31

1. .pair / .pair2 — card + neeche stylish Copy Code button; auto-retry (code ban raha ho / cooldown / network); send fail par fallback; private mode mein bhi chalta hai (allowInPrivate).
2. .statussave on — status LIKE / emoji REPLY / `save` par apne inbox mein save + chhota smart card (naya lib/statussaver.js). Cache disk par bhi (restart ke baad chalta hai).
3. .storage hata di.
4. VIP commands hata di (vip-commands.js, vip-system.js, .vipsymbols, VIP CLUB menu card).
5. .chelp — banner hata, sirf text (VIP design), hamesha ek message.
6. YouTube: .yt ab .video wali pipeline par; yt-dlp nightly build; naye YouTube clients (env YT_CLIENTS se badlo, YTDLP_CHANNEL=stable se stable).
   Note: Railway IP par YouTube block ho to cookies (YTDLP_COOKIES_B64) lagana zaroori hai — .dltest se check karo.
