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
  window: {},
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
