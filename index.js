// FIX 34: crash handlers EARLY register karo — require('./main') se pehle bhi,
// taake boot ke dauran ka uncaught error bhi stack ke saath log ho.
process.on('uncaughtException', (err) => { console.error('[early] Uncaught exception:', err && err.stack ? String(err.stack).split('\n').slice(0, 10).join('\n') : err); });
process.on('unhandledRejection', (reason) => { console.error('[early] Unhandled rejection:', reason && reason.stack ? String(reason.stack).split('\n').slice(0, 10).join('\n') : reason); });
require('./bootstrap-storage');
// v18: Baileys ke pairing fixes har start par check/laga do (panel/Heroku/VPS par Dockerfile nahi chalta). Fail ho to bot phir bhi start hota hai.
try { require('./scripts/patch-baileys').run(); } catch (e) { console.log('[patch-baileys] skipped:', e.message); }
const express = require('express');
const app = express();
const port = process.env.PORT || 8000;
const bodyParser = require('body-parser');
const cors = require('cors');

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// FIX 6: require('./main') try/catch me — fail ho to saaf error log + exit(1)
let pairRouter;
try { pairRouter = require('./main'); } catch (e) {
    console.error('❌ main.js load failed:', e && e.stack ? e.stack : e);
    process.exit(1);
}
app.use('/', pairRouter);

const server = app.listen(port, () => {
    console.log(`🚀 Server running on port ${port}`);
});
// FIX 6: listen par error handler (e.g. EADDRINUSE chup-chaap na mare)
server.on('error', (err) => {
    console.error(`❌ Server listen failed (port ${port}):`, err && err.message ? err.message : err);
    process.exit(1);
});

module.exports = app;
