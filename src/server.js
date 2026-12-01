require('dotenv').config();
const { Store } = require('./db/store');
const { ThreadsApiService } = require('./services/threadsApi');
const { AiService } = require('./services/aiService');
const { ApifySearchService } = require('./services/apifySearchService');
const { BrowserReplyService } = require('./services/browserReplyService');
const { AutoReplyEngine } = require('./services/autoReplyEngine');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3456;

const store = new Store();
const threadsApi = new ThreadsApiService(store);
const aiService = new AiService(store);
const apifySearch = new ApifySearchService(store);
const browserReply = new BrowserReplyService(store);
const engine = new AutoReplyEngine(store, threadsApi, aiService, apifySearch, browserReply);

const app = createApp({ store, threadsApi, aiService, apifySearch, browserReply, engine });

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Threads Auto-Reply Studio berjalan di http://localhost:${PORT}`);
  engine.restoreIfEnabled();
});

function shutdown() {
  engine.stop();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
