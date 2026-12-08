'use strict';

const http = require('node:http');
const path = require('node:path');
const { openDb } = require('./src/db');
const { createNotifier } = require('./src/notify');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'seat-swap.db');
// Show login codes on screen when no SMS/email provider is configured.
// Must be turned off (DEV_CODES=0) before real launch.
const DEV_CODES = process.env.DEV_CODES !== '0';

const db = openDb(DB_FILE);
const notifier = createNotifier(db);
const server = http.createServer(createApp(db, notifier, { devCodes: DEV_CODES }));

server.listen(PORT, () => {
  console.log(`Seat Swap running on http://localhost:${PORT}`);
  console.log(`Providers: ${JSON.stringify(notifier.providers)}  devCodes=${DEV_CODES}`);
});
