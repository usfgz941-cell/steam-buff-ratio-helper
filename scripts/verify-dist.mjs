import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const filename = 'steam_buff_ratio_helper.user.js';
const source = readFileSync(filename, 'utf8');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
assert.equal(source.match(/^\/\/\s*@version\s+(\S+)$/m)?.[1], version);
const forbiddenPatterns = [
  /7656119\d{10}/,
  /U\d{6,}_\d{8}_\d{8}_buy_normal\.csv/i,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
  /@connect\s+\*/,
  /@grant\s+GM_cookie/i,
  /\beval\s*\(|\bFunction\s*\(/,
  /^\/\/\s*@require\s+/m,
];

for (const pattern of forbiddenPatterns) {
  assert.doesNotMatch(source, pattern);
}

// Exercise the installed entry point under the same dynamic-code restriction as Steam.
const children = [];
const menus = [];
const context = vm.createContext({
  window: { addEventListener() {} },
  document: {
    body: { appendChild(button) { children.push(button); } },
    getElementById(id) { return children.find(child => child.id === id); },
    createElement() { return { addEventListener() {} }; },
  },
  localStorage: {
    getItem(key) {
      return key === 'sbrh.settings.v1' ? '{"rateMode":"manual"}' : null;
    },
  },
  GM_addStyle() {},
  GM_registerMenuCommand(name) { menus.push(name); },
  MutationObserver: class { observe() {} },
  setInterval() {},
}, { codeGeneration: { strings: false, wasm: false } });

await new vm.Script(source, { filename }).runInContext(context, { timeout: 2000 });
assert.ok(children.some(button => button.id === 'sbrh-launcher'), '启动后应出现挂刀助手入口');
assert.ok(menus.includes('打开挂刀助手设置'), '启动后应注册油猴菜单');
console.log('Verified standalone userscript v' + version);

// A grouped listing can initially return data for a different wear or StatTrak variant.
const coreContext = { module: { exports: {} } };
new vm.Script(source, { filename }).runInNewContext(coreContext);
const { readMarketPage } = coreContext.module.exports;
const item = { appid: 730, marketHashName: 'Example (Field-Tested)' };
const group = { appid: 730, listingQuery: { strItemName: 'G1234AB' }, buckets: [{ bucket_id: item.marketHashName }] };
function marketPage(name, currency) {
  const history = { ecurrency: currency, prices: [{ time: Math.floor(Date.now() / 1000), price_median: 51, purchases: 7 }] };
  const book = { eCurrency: currency, rgCompactSellOrders: [5900, 2, 6000, 400] };
  const queries = Object.entries({ orderbook: book, pricehistory: history }).map(([kind, data]) => ({
    queryKey: ['market', kind, item.appid, name], state: { data },
  }));
  const data = { loaderData: [JSON.stringify(group)], renderContext: { queryData: JSON.stringify({ queries }) } };
  return '<script type="application/json" id="valve-ssr-data">' + JSON.stringify(data) + '</script>';
}
const exactPage = marketPage(item.marketHashName, 18);
const quote = readMarketPage(exactPage, item, 18, 3);
assert.deepEqual(Array.from(quote.pricesMinor), [5900, 5900, 6000]);
assert.equal(quote.historyMedianMinor, 5100);
assert.equal(quote.recentDailyVolume, 7);
assert.equal(readMarketPage(marketPage('Example (Minimal Wear)', 18), item, 18, 3).variantPath,
  '/market/listings/730/G1234AB/' + encodeURIComponent(item.marketHashName));
assert.throws(() => readMarketPage(exactPage, item, 30, 3), /币种/);

const { parseBuffCsv, mergeRecords, feeQuote, recommendPrices } = coreContext.module.exports;
const header = '饰品,时间,交易状态,价格,己方Steam\n';
const row = 'Example,2026-10-01 09:00,交易成功,"￥1,234.50",';
const file = header + [row+'account-a',row+'account-a',row+'account-b',
  'Ignored,t,取消,10,account-a','Empty,t,,20,account-a','Bad,t,交易成功,1.2.3,account-a'].join('\n');
const { records } = parseBuffCsv(file);
assert.equal(records.length, 3);
assert.equal(new Set(records.map(r => r.id)).size, 3);
assert.equal(records[0].priceCny, 1234.50);
const old = { ...records[0], id: 'buff_' + coreContext.module.exports.stableHash([records[0].name,records[0].purchasedAt,'1234.5000','',''].join('|')), used: true };
const migrated = mergeRecords([old], records);
assert.equal(migrated.length, 3);
assert.equal(migrated.find(r => r.id === old.id).used, true);
assert.equal(mergeRecords(migrated, records).length, 3);
assert.throws(() => parseBuffCsv(header + '"unfinished'), /引号/);

const wallet = { wallet_market_minimum: 100, wallet_currency_increment: 100, wallet_currency: 18 };
const rates = { steam_fee: { fee_rate: .05 }, publisher_fee: { fee_rate: .1 } };
const fees = feeQuote(wallet, rates);
assert.equal(fees.buyerFor(100), 300);
assert.equal(fees.netFor(200), null);
assert.equal(feeQuote({}, rates), null);
assert.equal(feeQuote(wallet, {}), null);
assert.equal(feeQuote(wallet, { ...rates, publisher_fee: { fee_rate:.1, fee_cap:100, ecurrency:1 } }), null);
for (const cap of [0,300]) {
  const test = feeQuote(wallet, { ...rates, publisher_fee: { fee_rate:.1, fee_cap:cap, ecurrency:18 } });
  for (let net = 100; net <= 100000; net += 100) {
    assert.equal(test.netFor(test.buyerFor(net)), net);
    assert.ok((test.netFor(test.buyerFor(net)-1) ?? 0) < net);
  }
}
const prices = recommendPrices({ pricesMinor:[1000,1000,1000],historyMedianMinor:150,tickMinor:100 });
assert.ok(prices.quick <= prices.balanced && prices.balanced <= prices.patient);
console.log('Verified CSV re-import, account identities, fee boundaries and price ordering.');
