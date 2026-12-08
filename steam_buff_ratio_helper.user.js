// ==UserScript==
// @name         Steam 挂刀比例助手（BUFF CSV）
// @namespace    https://chatgpt.com/
// @version      0.1.6
// @description  导入 BUFF 购买记录，在 Steam 出售框实时显示实际挂刀比例，并按卖盘深度与近期成交给出快速/均衡/耐心挂价建议。
// @author       OpenAI
// @match        https://steamcommunity.com/id/*/inventory*
// @match        https://steamcommunity.com/profiles/*/inventory*
// @match        https://steamcommunity.com/my/inventory*
// @match        https://steamcommunity.com/market*
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @connect      bank.gov.ua
// @connect      steamcommunity.com
// @homepageURL  https://github.com/usfgz941-cell/steam-buff-ratio-helper
// @supportURL   https://github.com/usfgz941-cell/steam-buff-ratio-helper/issues
// @downloadURL  https://raw.githubusercontent.com/usfgz941-cell/steam-buff-ratio-helper/main/steam_buff_ratio_helper.user.js
// @updateURL    https://raw.githubusercontent.com/usfgz941-cell/steam-buff-ratio-helper/main/steam_buff_ratio_helper.user.js
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const Core = (() => {
    const WEAR_MAP = new Map([
      ['factory new', '崭新出厂'],
      ['minimal wear', '略有磨损'],
      ['field-tested', '久经沙场'],
      ['field tested', '久经沙场'],
      ['well-worn', '破损不堪'],
      ['well worn', '破损不堪'],
      ['battle-scarred', '战痕累累'],
      ['battle scarred', '战痕累累'],
    ]);

    function stableHash(input) {
      let hash = 2166136261;
      const text = String(input ?? '');
      for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(36);
    }

    function parseCsv(text) {
      if (typeof text !== 'string') throw new TypeError('CSV 内容必须是字符串');
      const src = text.replace(/^\uFEFF/, '');
      const rows = [];
      let row = [];
      let field = '';
      let inQuotes = false;

      for (let i = 0; i < src.length; i += 1) {
        const ch = src[i];
        if (inQuotes) {
          if (ch === '"') {
            if (src[i + 1] === '"') {
              field += '"';
              i += 1;
            } else {
              inQuotes = false;
            }
          } else {
            field += ch;
          }
          continue;
        }

        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          row.push(field);
          field = '';
        } else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && src[i + 1] === '\n') i += 1;
          row.push(field);
          field = '';
          if (row.some((value) => value !== '')) rows.push(row);
          row = [];
        } else {
          field += ch;
        }
      }

      if (inQuotes) throw new Error('CSV 引号未闭合，请重新导出原文件');
      row.push(field);
      if (row.some((value) => value !== '')) rows.push(row);
      return rows;
    }

    function parseHyperlinkCell(cell) {
      const raw = String(cell ?? '').trim();
      const match = raw.match(/^=HYPERLINK\(\s*"([^"]+)"\s*,\s*"([\s\S]*)"\s*\)$/i);
      if (!match) return { url: '', name: raw };
      return { url: match[1], name: match[2].replace(/""/g, '"') };
    }

    function parsePriceCny(value) {
      const raw = String(value ?? '').trim().replace(/^(?:CNY|RMB|[¥￥])\s*/i, '').replace(/\s*元$/, '');
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/.test(raw)) return NaN;
      const number = Number(raw.replace(/,/g, ''));
      return Number.isFinite(number) && number >= 0 ? number : NaN;
    }

    function normalizeItemName(value) {
      let text = String(value ?? '')
        .normalize('NFKC')
        .replace(/[｜丨]/g, '|')
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();

      for (const [english, chinese] of WEAR_MAP.entries()) {
        text = text.replace(new RegExp(`\\(${english.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`, 'ig'), `(${chinese})`);
      }

      const parts = text.split('|');
      let left = (parts.shift() ?? '').trim();
      const right = parts.join('|').trim();
      const qualities = [];

      if (/stattrak\s*(?:™|tm|®)?/i.test(left)) qualities.push('stattrak');
      if (/纪念品|souvenir/i.test(left)) qualities.push('souvenir');

      left = left
        .replace(/[（(]\s*stattrak\s*(?:™|tm|®)?\s*[）)]/ig, '')
        .replace(/[（(]\s*(?:纪念品|souvenir)\s*[）)]/ig, '')
        .replace(/\bstattrak\s*(?:™|tm|®)?\b/ig, '')
        .replace(/\bsouvenir\b/ig, '')
        .replace(/纪念品/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      const qualityPrefix = [...new Set(qualities)].sort().join('+');
      const canonical = [qualityPrefix, left, right]
        .filter(Boolean)
        .join('|')
        .replace(/\s*\|\s*/g, '|')
        .replace(/\s*\(\s*/g, '(')
        .replace(/\s*\)\s*/g, ')')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase('zh-CN');

      return canonical;
    }

    function parseUrlMeta(url) {
      try {
        const parsed = new URL(url);
        const goodsMatch = parsed.pathname.match(/\/goods\/(\d+)/);
        return {
          goodsId: goodsMatch?.[1] ?? '',
          classid: parsed.searchParams.get('classid') ?? '',
          instanceid: parsed.searchParams.get('instanceid') ?? '',
          assetid: parsed.searchParams.get('assetid') ?? '',
          appid: parsed.searchParams.get('appid') ?? '730',
        };
      } catch {
        return { goodsId: '', classid: '', instanceid: '', assetid: '', appid: '730' };
      }
    }

    function parseBuffCsv(text) {
      const rows = parseCsv(text);
      if (rows.length < 2) throw new Error('CSV 中没有可读取的购买记录');

      const headers = rows[0].map((header) => String(header).trim());
      const required = ['饰品', '时间', '交易状态', '价格'];
      for (const field of required) {
        if (!headers.includes(field)) throw new Error(`CSV 缺少“${field}”列`);
      }

      const index = Object.fromEntries(headers.map((header, i) => [header, i]));
      const records = [];
      const warnings = [];
      const occurrences = new Map();

      for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const status = String(row[index['交易状态']] ?? '').trim();
        if (status !== '交易成功') continue;

        const { url, name } = parseHyperlinkCell(row[index['饰品']]);
        const priceCny = parsePriceCny(row[index['价格']]);
        const purchasedAt = String(row[index['时间']] ?? '').trim();
        if (!name || !Number.isFinite(priceCny) || priceCny <= 0 || !purchasedAt) {
          warnings.push(`第 ${rowIndex + 1} 行无法解析，已跳过`);
          continue;
        }

        const meta = parseUrlMeta(url);
        const steamId = String(row[index['己方Steam']] ?? '').replace(/^'/, '').trim();
        const key = JSON.stringify([steamId, name, purchasedAt, priceCny, meta.assetid, meta.goodsId]);
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        records.push({
          id: 'buff2:' + key + ':' + occurrence,
          name: name.trim(),
          normalizedName: normalizeItemName(name),
          purchasedAt,
          purchasedAtMs: Number.isFinite(Date.parse(purchasedAt.replace(' ', 'T')))
            ? Date.parse(purchasedAt.replace(' ', 'T'))
            : 0,
          priceCny,
          status: status || '交易成功',
          url,
          game: String(row[index['游戏']] ?? 'csgo').trim(),
          steamId,
          ...meta,
          used: false,
        });
      }

      records.sort((a, b) => a.purchasedAtMs - b.purchasedAtMs || a.id.localeCompare(b.id));
      return { records, warnings };
    }

    function levenshtein(a, b) {
      const s = String(a ?? '');
      const t = String(b ?? '');
      if (s === t) return 0;
      if (!s.length) return t.length;
      if (!t.length) return s.length;
      let previous = Array.from({ length: t.length + 1 }, (_, i) => i);
      for (let i = 1; i <= s.length; i += 1) {
        const current = [i];
        for (let j = 1; j <= t.length; j += 1) {
          current[j] = Math.min(
            current[j - 1] + 1,
            previous[j] + 1,
            previous[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1),
          );
        }
        previous = current;
      }
      return previous[t.length];
    }

    function similarity(a, b) {
      const x = normalizeItemName(a);
      const y = normalizeItemName(b);
      if (!x || !y) return 0;
      if (x === y) return 1;
      const maxLength = Math.max(x.length, y.length);
      return maxLength ? 1 - levenshtein(x, y) / maxLength : 1;
    }

    function findRecordMatches(itemNames, records, marketHashName = '') {
      const canonical = normalizeItemName(marketHashName);
      const traits = [...new Set(['stattrak', 'souvenir', ...WEAR_MAP.values()])].filter(trait => canonical.includes(trait));
      const candidates = [...new Set((itemNames ?? []).filter(Boolean).map(normalizeItemName))]
        .filter(name => traits.every(trait => name.includes(trait)));
      const exact = records.filter((record) => candidates.includes(record.normalizedName));
      if (exact.length) {
        return exact
          .map((record) => ({ record, score: 1, exact: true }))
          .sort((a, b) => Number(a.record.used) - Number(b.record.used)
            || a.record.purchasedAtMs - b.record.purchasedAtMs);
      }

      const scored = records
        .map((record) => ({
          record,
          score: Math.max(0, ...candidates.map((candidate) => similarity(candidate, record.normalizedName))),
          exact: false,
        }))
        .filter((entry) => entry.score >= 0.82)
        .sort((a, b) => b.score - a.score
          || Number(a.record.used) - Number(b.record.used)
          || a.record.purchasedAtMs - b.record.purchasedAtMs);
      return scored;
    }

    function mergeRecords(existing, incoming) {
      const oldById = new Map((existing ?? []).map((record) => [record.id, record]));
      const merged = new Map(oldById);
      for (const record of incoming ?? []) {
        // Retain the ID of a pre-0.1.6 record, including existing manual assignments.
        const legacyId = 'buff_' + stableHash([record.name, record.purchasedAt, record.priceCny.toFixed(4),
          record.assetid || '', record.goodsId || ''].join('|'));
        const legacy = oldById.get(legacyId);
        const samePurchase = legacy && legacy.name === record.name && legacy.purchasedAt === record.purchasedAt
          && legacy.priceCny === record.priceCny && (legacy.steamId || '') === record.steamId
          && (legacy.assetid || '') === record.assetid && (legacy.goodsId || '') === record.goodsId;
        const id = samePurchase && record.id.endsWith(':1') ? legacyId : record.id;
        merged.set(id, { ...record, id, used: oldById.get(id)?.used ?? false });
      }
      return [...merged.values()].sort((a, b) => a.purchasedAtMs - b.purchasedAtMs || a.id.localeCompare(b.id));
    }

    function groupPrices(pricesMinor) {
      const map = new Map();
      for (const price of pricesMinor ?? []) {
        if (!Number.isFinite(price) || price <= 0) continue;
        const value = Math.round(price);
        map.set(value, (map.get(value) ?? 0) + 1);
      }
      return [...map.entries()]
        .map(([priceMinor, count]) => ({ priceMinor, count }))
        .sort((a, b) => a.priceMinor - b.priceMinor);
    }

    function weightedMedian(points) {
      const valid = (points ?? [])
        .filter((point) => Number.isFinite(point.value) && point.value > 0 && Number.isFinite(point.weight) && point.weight > 0)
        .sort((a, b) => a.value - b.value);
      const total = valid.reduce((sum, point) => sum + point.weight, 0);
      if (!total) return null;
      let acc = 0;
      for (const point of valid) {
        acc += point.weight;
        if (acc >= total / 2) return point.value;
      }
      return valid.at(-1)?.value ?? null;
    }

    function inferTickMinor(groups, fallback = 100) {
      if (!groups?.length) return fallback;
      const diffs = [];
      for (let i = 1; i < Math.min(groups.length, 10); i += 1) {
        const diff = groups[i].priceMinor - groups[i - 1].priceMinor;
        if (diff > 0) diffs.push(diff);
      }
      if (!diffs.length) return fallback;
      const small = Math.min(...diffs);
      if (small >= fallback) return fallback;
      return Math.max(1, small);
    }

    function recommendPrices({
      pricesMinor,
      floorBuyerMinor = 0,
      historyMedianMinor = null,
      recentDailyVolume = null,
      tickMinor = null,
    }) {
      const groups = groupPrices(pricesMinor);
      const fallbackTick = 100;
      const tick = Math.max(1, tickMinor ?? inferTickMinor(groups, fallbackTick));
      const floor = Math.max(0, Math.round(floorBuyerMinor || 0));

      if (!groups.length) {
        const only = Math.max(floor, tick);
        return {
          quick: only,
          balanced: only,
          patient: only,
          groups,
          tickMinor: tick,
          reasons: {
            quick: '未读取到卖盘，使用比例底线',
            balanced: '未读取到卖盘，使用比例底线',
            patient: '未读取到卖盘，使用比例底线',
          },
        };
      }

      const lowest = groups[0].priceMinor;
      const firstGroups = groups.slice(0, 6);
      let denseIndex = firstGroups.findIndex((group) => group.count >= 3);
      if (denseIndex < 0) {
        let bestCount = -1;
        denseIndex = 0;
        firstGroups.forEach((group, index) => {
          if (group.count > bestCount) {
            bestCount = group.count;
            denseIndex = index;
          }
        });
      }
      const dense = firstGroups[denseIndex] ?? groups[0];
      const queueThroughDense = groups
        .filter((group) => group.priceMinor <= dense.priceMinor)
        .reduce((sum, group) => sum + group.count, 0);

      const quick = Math.max(lowest, floor);
      const volumeBudget = Number.isFinite(recentDailyVolume) && recentDailyVolume > 0
        ? Math.max(3, Math.min(20, Math.round(recentDailyVolume * 0.25)))
        : 5;

      let balanced;
      let balancedReason;
      const gapFromLow = dense.priceMinor - lowest;
      if (denseIndex > 0 && gapFromLow > tick * 2) {
        balanced = dense.priceMinor - tick;
        balancedReason = `忽略低价孤单，压在 ${dense.count} 件密集卖盘前一档`;
      } else if (queueThroughDense <= volumeBudget) {
        balanced = dense.priceMinor + tick;
        balancedReason = `前方约 ${queueThroughDense} 件，挂在密集价位后一档，少让价`;
      } else {
        balanced = dense.priceMinor;
        balancedReason = `当前低价队列较深，跟随 ${dense.count} 件密集价位`;
      }

      balanced = Math.max(balanced, floor);
      if (Number.isFinite(historyMedianMinor) && historyMedianMinor > 0) {
        const cap = Math.round(historyMedianMinor * 1.03);
        if (balanced > cap) {
          balanced = Math.max(lowest, floor, cap);
          balancedReason += '；受近期成交中位价限制';
        }
      }

      const patientQueueBudget = Number.isFinite(recentDailyVolume) && recentDailyVolume > 0
        ? Math.max(6, Math.min(50, Math.round(recentDailyVolume * 0.75)))
        : 10;
      let cumulative = 0;
      let patientBase = dense.priceMinor;
      for (const group of groups.slice(0, 10)) {
        cumulative += group.count;
        if (cumulative <= patientQueueBudget) patientBase = group.priceMinor;
        else break;
      }
      let patient = patientBase + tick;
      if (Number.isFinite(historyMedianMinor) && historyMedianMinor > 0) {
        patient = Math.max(patient, Math.round(historyMedianMinor));
        patient = Math.min(patient, Math.round(historyMedianMinor * 1.08));
      }
      patient = Math.max(patient, balanced, floor);

      return {
        quick,
        balanced,
        patient,
        groups,
        tickMinor: tick,
        reasons: {
          quick: floor > lowest ? '当前市场价低于比例底线，按底线挂' : '跟随当前最低卖价，优先成交',
          balanced: balancedReason,
          patient: `允许约 ${patientQueueBudget} 件排队，换取更低比例`,
        },
      };
    }

    function feeQuote(wallet, data) {
      const minimum = Number(wallet?.wallet_market_minimum);
      const step = Number(wallet?.wallet_currency_increment);
      if (!Number.isSafeInteger(minimum) || minimum <= 0 || !Number.isSafeInteger(step) || step <= 0) return null;
      const rules = [data?.steam_fee, data?.publisher_fee];
      for (const rule of rules) {
        if (rule?.fee_rate == null || String(rule.fee_rate).trim() === '') return null;
        const rate = Number(rule.fee_rate);
        const cap = Number(rule.fee_cap ?? 0);
        if (!Number.isFinite(rate) || rate < 0 || !Number.isSafeInteger(cap) || cap < 0
          || (cap && Number(rule.ecurrency) !== Number(wallet.wallet_currency))) return null;
      }
      function buyerFor(net) {
        const base = net <= minimum ? minimum : Math.ceil(net / step) * step;
        let total = base;
        for (const rule of rules) {
          if (Number(rule.fee_rate) <= 0.00001) continue;
          const raw = Math.trunc(base * Number(rule.fee_rate));
          const fee = raw <= minimum ? minimum : Math.max(step, Math.round(raw / step) * step);
          total += Math.min(fee, Number(rule.fee_cap) || Infinity);
        }
        return total;
      }
      function netFor(total) {
        if (!Number.isSafeInteger(total) || total < buyerFor(minimum)) return null;
        let low = 0;
        let high = Math.floor(total / step);
        while (low < high) {
          const mid = low + Math.ceil((high - low) / 2);
          if (buyerFor(mid * step) <= total) low = mid;
          else high = mid - 1;
        }
        return Math.max(minimum, low * step);
      }
      return { buyerFor, netFor };
    }

    function calculateRatio(costCny, uahPerCny, receiveMinor, divisor = 100) {
      if (![costCny, uahPerCny, receiveMinor, divisor].every(Number.isFinite)
        || costCny <= 0 || uahPerCny <= 0 || receiveMinor <= 0 || divisor <= 0) return null;
      return (costCny * uahPerCny) / (receiveMinor / divisor);
    }

    function parseHistory(data) {
      if (!Array.isArray(data?.prices)) return { historyMedianMinor: null, recentDailyVolume: null };
      const now = Date.now();
      const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
      const oneDayAgo = now - 24 * 60 * 60 * 1000;
      const points = [];
      let volume24h = 0;

      data.prices.forEach((row, index) => {
        const modern = !Array.isArray(row);
        const priceMajor = Number(modern ? row?.price_median : row[1]);
        const volume = Number(String(modern ? row?.purchases : row[2]).replace(/,/g, '')) || 1;
        if (!Number.isFinite(priceMajor) || priceMajor <= 0) return;
        const rawDate = String(row?.[0] ?? '');
        const normalizedDate = rawDate.replace(/:\s*([+-])(\d+)$/, (_match, sign, hours) => ` GMT${sign}${String(hours).padStart(2, '0')}00`);
        let timestamp = modern ? Number(row?.time) * 1000 : Date.parse(normalizedDate);
        if (modern && !Number.isFinite(timestamp)) return;
        if (!Number.isFinite(timestamp)) timestamp = Date.parse(rawDate.replace(/:\s*\+\d+$/, ' GMT+0000'));
        const fromEnd = data.prices.length - 1 - index;
        const isRecent7d = Number.isFinite(timestamp) ? timestamp >= sevenDaysAgo : fromEnd < 168;
        const isRecent24h = Number.isFinite(timestamp) ? timestamp >= oneDayAgo : fromEnd < 24;
        if (isRecent7d) points.push({ value: Math.round(priceMajor * 100), weight: volume });
        if (isRecent24h) volume24h += volume;
      });

      return {
        historyMedianMinor: weightedMedian(points),
        recentDailyVolume: volume24h > 0 ? volume24h : null,
      };
    }

    function readMarketPage(html, item, currency, count) {
      const json = html.match(/<script\b[^>]*\bid=["']valve-ssr-data["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
      if (!json) throw new Error('Steam 没有返回可读取的卖盘数据');
      const page = JSON.parse(json);
      const queries = JSON.parse(page.renderContext.queryData).queries;
      function itemQuery(name) {
        return queries.find(({ queryKey }) => queryKey[0] === 'market' && queryKey[1] === name
          && Number(queryKey[2]) === item.appid && queryKey[3] === item.marketHashName)?.state?.data;
      }
      const book = itemQuery('orderbook');
      if (!book) {
        // A group page may default to a different wear or StatTrak variant.
        const group = page.loaderData.map(entry => typeof entry === 'string' ? JSON.parse(entry) : entry)
          .find(entry => Number(entry?.appid) === item.appid
            && entry.buckets?.some(bucket => bucket.bucket_id === item.marketHashName));
        const name = group?.listingQuery?.strItemName;
        if (!name || !/^G[0-9A-F]+$/i.test(name)) throw new Error('Steam 未返回这件饰品的卖盘');
        return { variantPath: '/market/listings/' + item.appid + '/' + name + '/' + encodeURIComponent(item.marketHashName) };
      }
      if (Number(book.eCurrency) !== currency) throw new Error('市场报价币种与当前钱包不一致');
      const pricesMinor = [];
      const levels = book.rgCompactSellOrders ?? [];
      for (let i = 0; i + 1 < levels.length && pricesMinor.length < count; i += 2) {
        const amount = Number(levels[i]);
        const quantity = Number(levels[i + 1]);
        if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) continue;
        pricesMinor.push(...Array(Math.min(quantity, count - pricesMinor.length)).fill(amount));
      }
      const history = itemQuery('pricehistory');
      return { pricesMinor, ...parseHistory(Number(history?.ecurrency) === currency ? history : null) };
    }

    return {
      stableHash,
      parseCsv,
      parseHyperlinkCell,
      parsePriceCny,
      normalizeItemName,
      parseBuffCsv,
      findRecordMatches,
      mergeRecords,
      groupPrices,
      weightedMedian,
      inferTickMinor,
      recommendPrices,
      feeQuote,
      calculateRatio,
      parseHistory,
      readMarketPage,
    };
  })();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
    return;
  }

  const uw = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const APP = Object.freeze({
    version: '0.1.6',
    recordsKey: 'sbrh.buffRecords.v1',
    settingsKey: 'sbrh.settings.v1',
    assignmentsKey: 'sbrh.assignments.v1',
    rateKey: 'sbrh.nbuRate.v1',
    marketCacheKey: 'sbrh.marketCache.v1',
  });

  const DEFAULT_SETTINGS = Object.freeze({
    ratioLimit: 0.70,
    rateMode: 'nbu',
    manualUahPerCny: 6.65,
    recommendationMode: 'balanced',
    marketCount: 20,
    autoRefreshMarket: true,
  });

  const state = {
    records: loadJson(APP.recordsKey, []),
    settings: { ...DEFAULT_SETTINGS, ...loadJson(APP.settingsKey, {}) },
    assignments: loadJson(APP.assignmentsKey, {}),
    currentRate: null,
    fees: null,
    sale: null,
    panel: null,
    settingsModal: null,
    lastAssetId: null,
    lastBuyerMinor: null,
    lastReceiveMinor: null,
    currentItem: null,
    currentMatches: [],
    selectedRecordId: null,
    marketData: null,
    marketRequestToken: 0,
  };

  function loadJson(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      console.warn('[挂刀助手] 读取本地数据失败', key, error);
      return fallback;
    }
  }

  function saveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function ledgerWrite(operation) {
    return navigator.locks ? navigator.locks.request('sbrh.ledger.v1', operation) : Promise.resolve().then(operation);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function number(value, digits = 2) {
    return Number(value).toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function toast(message, type = 'info') {
    let box = document.getElementById('sbrh-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sbrh-toast';
      document.body.appendChild(box);
    }
    box.textContent = message;
    box.dataset.type = type;
    box.classList.add('show');
    clearTimeout(box._timer);
    box._timer = setTimeout(() => box.classList.remove('show'), 2600);
  }

  function gmGet(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 12000,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) resolve(response.responseText);
          else reject(new Error(`HTTP ${response.status}`));
        },
        onerror: () => reject(new Error('网络请求失败')),
        ontimeout: () => reject(new Error('网络请求超时')),
      });
    });
  }

  let rateRequest = 0;
  async function getExchangeRate(force = false) {
    const generation = ++rateRequest;
    if (state.settings.rateMode === 'manual') {
      const manual = Number(state.settings.manualUahPerCny);
      if (Number.isFinite(manual) && manual > 0) {
        state.currentRate = { rate: manual, source: '手动', date: '' };
        return state.currentRate;
      }
    }

    const cached = loadJson(APP.rateKey, null);
    if (!force && cached?.rate && Date.now() - cached.fetchedAt < 12 * 60 * 60 * 1000) {
      state.currentRate = cached;
      return cached;
    }

    try {
      const body = await gmGet('https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=CNY&json');
      const data = JSON.parse(body);
      const item = Array.isArray(data) ? data.find((entry) => String(entry.cc).toUpperCase() === 'CNY') : null;
      const rate = Number(item?.rate);
      if (!Number.isFinite(rate) || rate < 1 || rate > 20) throw new Error('NBU 返回的 CNY 汇率异常');
      const result = {
        rate,
        source: 'NBU',
        date: String(item?.exchangedate ?? ''),
        fetchedAt: Date.now(),
      };
      if (generation !== rateRequest) return state.currentRate;
      saveJson(APP.rateKey, result);
      state.currentRate = result;
      return result;
    } catch (error) {
      if (generation !== rateRequest) return state.currentRate;
      console.warn('[挂刀助手] NBU 汇率获取失败', error);
      if (cached?.rate) {
        state.currentRate = { ...cached, source: `${cached.source || '缓存'}（缓存）` };
        return state.currentRate;
      }
      state.currentRate = null;
      throw error;
    }
  }

  function getWalletCurrencyCode() {
    try {
      const walletCurrency = uw.g_rgWalletInfo?.wallet_currency;
      if (Number.isFinite(walletCurrency) && typeof uw.GetCurrencyCode === 'function') {
        return uw.GetCurrencyCode(walletCurrency);
      }
    } catch {}
    return 'UAH';
  }

  function formatMinor(minor) {
    if (!Number.isFinite(minor)) return '—';
    try {
      const code = getWalletCurrencyCode();
      if (typeof uw.v_currencyformat === 'function') return uw.v_currencyformat(Math.round(minor), code);
    } catch {}
    return `₴${number(minor / 100, Number.isInteger(minor / 100) ? 0 : 2)}`;
  }

  function findSaleFields() {
    // The React inventory dialog renders both unit prices with a numeric zero
    // placeholder. Quantity has no such placeholder. The order is the same on mobile.
    if (/\/inventory\/?$/.test(location.pathname)) {
      const agreement = 'form a[href^="https://store.steampowered.com/subscriber_agreement"]';
      for (const link of document.querySelectorAll(agreement)) {
        const dialog = link.closest('form');
        if (!dialog || !dialog.querySelector('img[alt]') || !dialog.getClientRects().length) continue;
        const prices = [...dialog.querySelectorAll('input[placeholder="0"], input[placeholder="0.00"]')]
          .filter(input => !input.readOnly && !input.disabled && input.getClientRects().length);
        if (prices.length === 2) return { dialog, buyer: prices[0], receive: prices[1], modern: true };
      }
    }

    const dialog = document.getElementById('market_sell_dialog');
    if (!dialog?.getClientRects().length) return null;
    const buyer = dialog.querySelector('#market_sell_buyercurrency_input');
    const receive = dialog.querySelector('#market_sell_currency_input');
    return buyer && receive ? { dialog, buyer, receive, modern: false } : null;
  }

  function getSellDialogItem() {
    const dialogItem = uw.SellItemDialog?.m_item;
    const selectedItem = uw.g_ActiveInventory?.selectedItem;
    const modern = state.sale?.modern;
    const previewName = modern ? state.sale.dialog.querySelector('img[alt]')?.alt?.trim() : '';
    let raw = modern ? selectedItem : dialogItem || selectedItem;
    if (previewName && raw && ![raw.name, raw.description?.name, raw.description?.market_name,
      raw.description?.market_hash_name].includes(previewName)) raw = null;
    const description = raw?.description || raw || {};
    const domNames = modern ? [previewName] : [
      document.querySelector('#market_sell_dialog_item_name')?.textContent,
      document.querySelector('#market_sell_dialog .market_listing_item_name')?.textContent,
      document.querySelector('#market_sell_dialog .hover_item_name')?.textContent,
      document.querySelector('#market_sell_dialog .item_desc_game_info')?.previousElementSibling?.textContent,
    ];
    const names = [
      raw?.name,
      raw?.market_name,
      raw?.market_hash_name,
      description?.name,
      description?.market_name,
      description?.market_hash_name,
      ...domNames,
    ].filter(Boolean).map((name) => String(name).trim());

    const appid = Number(raw?.appid ?? description?.appid ?? 730);
    const assetId = String(raw?.id ?? raw?.assetid ?? '');
    const marketHashName = String(description?.market_hash_name ?? raw?.market_hash_name ?? '').trim();
    return {
      raw,
      description,
      appid: Number.isFinite(appid) ? appid : 730,
      assetId,
      marketHashName,
      names: [...new Set(names)],
      localizedName: names.find((name) => /[\u3400-\u9fff]/.test(name)) || names[0] || '未知饰品',
      marketFee: Number(raw?.market_fee ?? description?.market_fee),
    };
  }

  function getPriceMinorExact() {
    const fields = state.sale;
    if (!fields) return { buyerMinor: null, receiveMinor: null };
    if (fields.modern) {
      return { buyerMinor: modernPriceMinor(fields.buyer), receiveMinor: modernPriceMinor(fields.receive) };
    }
    let buyerMinor = null;
    let receiveMinor = null;
    try {
      if (typeof uw.SellItemDialog?.GetBuyerPriceAsInt === 'function') {
        buyerMinor = Number(uw.SellItemDialog.GetBuyerPriceAsInt());
      }
      if (typeof uw.SellItemDialog?.GetPriceAsInt === 'function') {
        receiveMinor = Number(uw.SellItemDialog.GetPriceAsInt());
      }
    } catch (error) {
      console.debug('[挂刀助手] Steam 精确金额读取失败', error);
    }

    if (!Number.isFinite(buyerMinor) || buyerMinor <= 0) buyerMinor = parseInputMinor(fields.buyer);
    if (!Number.isFinite(receiveMinor) || receiveMinor <= 0) receiveMinor = parseInputMinor(fields.receive);
    return { buyerMinor, receiveMinor };
  }

  function modernPriceMinor(input) {
    const text = input.value.trim().replace(/\s/g, '');
    if (!/^\d+(?:[.,]\d+)*$/.test(text)) return null;
    const parts = text.split(/[.,]/);
    const tail = parts.pop();
    const grouped = tail.length === 3 && parts.length > 0 && parts[parts.length - 1] !== '0';
    const value = !parts.length || grouped ? parts.join('') + tail : parts.join('') + '.' + tail;
    const amount = input.placeholder === '0' ? Math.trunc(Number(value)) : Number(value);
    return amount > 0 ? Math.round(amount * 100) : null;
  }

  function parseInputMinor(input) {
    const value = input.value;
    if (!value) return null;
    try {
      const code = getWalletCurrencyCode();
      if (typeof uw.GetPriceValueAsInt === 'function') {
        const parsed = Number(uw.GetPriceValueAsInt(value, code));
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    } catch {}
    const normalized = String(value).replace(/\s/g, '').replace(',', '.').replace(/[^0-9.-]/g, '');
    const major = Number.parseFloat(normalized);
    return Number.isFinite(major) ? Math.round(major * 100) : null;
  }

  const feeCache = new Map();
  async function loadFees(item, force = false) {
    const wallet = uw.g_rgWalletInfo;
    if (Number(wallet?.wallet_currency) !== 18 || !(Number(wallet.wallet_market_minimum) > 0)
      || !(Number(wallet.wallet_currency_increment) > 0)) return null;
    const key = item.appid + ':' + wallet.wallet_currency;
    let entry = feeCache.get(key);
    if (force || !entry || Date.now() >= entry.expires) {
      const request = fetch('/market/ajaxfeestructure/?appid=' + item.appid, {
        credentials: 'same-origin', signal: AbortSignal.timeout(7000),
      }).then(async response => {
        if (!response.ok) return null;
        const data = await response.json();
        return Number(data.success) === 1 ? Core.feeQuote(wallet, data) : null;
      }).catch(() => null);
      entry = { request, expires: Date.now() + 30000 };
      feeCache.set(key, entry);
    }
    return entry.request;
  }

  function ratioFloorForRecord(record) {
    const rate = Number(state.currentRate?.rate);
    const limit = Number(state.settings.ratioLimit);
    if (!record || !(rate > 0 && limit > 0)) return null;
    const desiredReceiveMinor = Math.ceil((record.priceCny * rate / limit) * 100);
    const buyerMinor = state.fees ? Math.ceil(state.fees.buyerFor(desiredReceiveMinor) / 100) * 100 : null;
    return { desiredReceiveMinor, buyerMinor, receiveMinor: buyerMinor && state.fees.netFor(buyerMinor) };
  }

  function currentRecord() {
    return state.records.find((record) => record.id === state.selectedRecordId) ?? null;
  }

  function updateMatches(item) {
    const owner = String(uw.g_steamID || '');
    const eligible = state.records.filter(r => (!r.appid || Number(r.appid) === item.appid)
      && (!owner || !r.steamId || owner === r.steamId));
    state.currentMatches = Core.findRecordMatches(item.names, eligible, item.marketHashName);
    const scopedKey = owner + ':' + item.appid + ':' + item.assetId;
    const prior = owner && item.assetId && state.assignments[scopedKey];
    const legacy = item.assetId && state.assignments[item.assetId];
    const choice = state.currentMatches.find(({ record }) => !record.used && (record.id === prior ||
      (record.id === legacy && owner && record.steamId === owner)));
    const exact = state.currentMatches.find(({ record, exact }) => exact && !record.used && owner && record.steamId === owner);
    state.selectedRecordId = (choice || exact)?.record.id ?? null;
  }

  function saveAssignment() {
    const item = state.currentItem;
    if (!item?.assetId || !state.selectedRecordId || !uw.g_steamID) return;
    const key = String(uw.g_steamID || '') + ':' + item.appid + ':' + item.assetId;
    const selected = state.selectedRecordId;
    return ledgerWrite(() => {
      const assignments = { ...loadJson(APP.assignmentsKey, {}), [key]: selected };
      saveJson(APP.assignmentsKey, assignments);
      state.assignments = assignments;
    });
  }

  function injectStyles() {
    GM_addStyle(`
      #sbrh-launcher{position:fixed;right:18px;bottom:18px;z-index:100000;background:#1a9fff;color:#fff;border:0;border-radius:8px;padding:10px 14px;font-size:14px;font-weight:700;box-shadow:0 6px 24px rgba(0,0,0,.35);cursor:pointer}
      #sbrh-launcher:hover{background:#47b8ff}
      #sbrh-panel{margin:14px 0 6px;padding:14px;border:1px solid #3b6b8d;border-radius:6px;background:linear-gradient(180deg,#162532,#101a23);color:#d6e8f5;font:14px/1.45 Arial,"Microsoft YaHei",sans-serif}
      #sbrh-panel .sbrh-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
      #sbrh-panel .sbrh-title{font-weight:700;font-size:16px;color:#fff}
      #sbrh-panel .sbrh-actions{display:flex;gap:6px;flex-wrap:wrap}
      #sbrh-panel button,#sbrh-modal button{border:0;border-radius:4px;padding:6px 9px;background:#2d6f96;color:#fff;cursor:pointer;font-weight:600}
      #sbrh-panel button:hover,#sbrh-modal button:hover{filter:brightness(1.13)}
      #sbrh-panel button.secondary,#sbrh-modal button.secondary{background:#44515c}
      #sbrh-panel button.good{background:#4a8f30}
      #sbrh-panel .sbrh-grid{display:grid;grid-template-columns:minmax(92px,auto) 1fr;gap:6px 10px;align-items:center}
      #sbrh-panel .label{color:#8faabd}
      #sbrh-panel .value{color:#f4f8fb;min-width:0}
      #sbrh-panel .ratio{font-size:21px;font-weight:800;letter-spacing:.3px}
      #sbrh-panel .ratio.good{color:#7ed957}
      #sbrh-panel .ratio.warn{color:#f2c94c}
      #sbrh-panel .ratio.bad{color:#ff6b6b}
      #sbrh-panel select{width:100%;max-width:420px;background:#0e1720;color:#d6e8f5;border:1px solid #45657a;border-radius:4px;padding:6px}
      #sbrh-panel .sbrh-market{margin-top:10px;padding-top:10px;border-top:1px solid #2d4353}
      #sbrh-panel .sbrh-recs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin-top:8px}
      #sbrh-panel .sbrh-rec{background:#0e1821;border:1px solid #2c4558;border-radius:5px;padding:8px;cursor:pointer}
      #sbrh-panel .sbrh-rec:hover{border-color:#66c0f4}
      #sbrh-panel .sbrh-rec.active{border-color:#7ed957;box-shadow:0 0 0 1px #7ed957 inset}
      #sbrh-panel .sbrh-rec b{display:block;font-size:16px;color:#fff}
      #sbrh-panel .sbrh-rec small{display:block;color:#91a8b8;margin-top:3px}
      #sbrh-panel .muted{color:#8095a4;font-size:12px}
      #sbrh-panel .error{color:#ff8d8d}
      #sbrh-modal-backdrop{position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;padding:18px}
      #sbrh-modal{width:min(680px,96vw);max-height:90vh;overflow:auto;background:#17212b;color:#d8e7f2;border:1px solid #4d738c;border-radius:8px;box-shadow:0 18px 70px rgba(0,0,0,.55);padding:18px;font:14px/1.5 Arial,"Microsoft YaHei",sans-serif}
      #sbrh-modal h2{margin:0 0 14px;color:#fff;font-size:20px}
      #sbrh-modal .row{display:grid;grid-template-columns:150px 1fr;gap:10px;align-items:center;margin:10px 0}
      #sbrh-modal input[type=number],#sbrh-modal select{width:100%;box-sizing:border-box;background:#0d151c;color:#fff;border:1px solid #49677b;border-radius:4px;padding:7px}
      #sbrh-modal .buttons{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}
      #sbrh-modal .status{background:#0f1820;border-radius:5px;padding:10px;margin:10px 0;color:#9ec0d5}
      #sbrh-modal .privacy{font-size:12px;color:#8297a7;border-top:1px solid #304553;padding-top:10px;margin-top:15px}
      #sbrh-toast{position:fixed;left:50%;top:22px;transform:translate(-50%,-16px);z-index:100010;background:#1f2e39;color:#fff;padding:10px 16px;border-radius:5px;box-shadow:0 8px 30px rgba(0,0,0,.45);opacity:0;pointer-events:none;transition:.2s}
      #sbrh-toast.show{opacity:1;transform:translate(-50%,0)}
      #sbrh-toast[data-type=error]{background:#8d3030}
      #sbrh-toast[data-type=success]{background:#387c31}
      @media(max-width:620px){#sbrh-panel .sbrh-recs{grid-template-columns:1fr}#sbrh-modal .row{grid-template-columns:1fr}}
    `);
  }

  function createLauncher() {
    if (document.getElementById('sbrh-launcher')) return;
    const button = document.createElement('button');
    button.id = 'sbrh-launcher';
    button.type = 'button';
    button.textContent = '挂刀助手';
    button.addEventListener('click', openSettings);
    document.body.appendChild(button);
  }

  function openSettings() {
    state.settingsModal?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'sbrh-modal-backdrop';
    backdrop.innerHTML = `
      <div id="sbrh-modal" role="dialog" aria-modal="true">
        <h2>Steam 挂刀比例助手</h2>
        <div class="status" id="sbrh-data-status"></div>
        <div class="row">
          <label>BUFF 购买记录</label>
          <div><button id="sbrh-import">导入 / 更新 CSV</button> <button id="sbrh-clear" class="secondary">清空记录</button><input id="sbrh-file" type="file" accept=".csv,text/csv" hidden></div>
        </div>
        <div class="row">
          <label for="sbrh-ratio-limit">比例底线</label>
          <input id="sbrh-ratio-limit" type="number" min="0.01" max="2" step="0.01" value="${escapeHtml(state.settings.ratioLimit)}">
        </div>
        <div class="row">
          <label for="sbrh-rate-mode">人民币→格里夫纳</label>
          <select id="sbrh-rate-mode">
            <option value="nbu" ${state.settings.rateMode === 'nbu' ? 'selected' : ''}>NBU 官方汇率（自动）</option>
            <option value="manual" ${state.settings.rateMode === 'manual' ? 'selected' : ''}>手动汇率</option>
          </select>
        </div>
        <div class="row">
          <label for="sbrh-manual-rate">₴ / ¥1</label>
          <input id="sbrh-manual-rate" type="number" min="0.01" max="50" step="0.0001" value="${escapeHtml(state.settings.manualUahPerCny)}">
        </div>
        <div class="row">
          <label for="sbrh-rec-mode">默认建议</label>
          <select id="sbrh-rec-mode">
            <option value="quick" ${state.settings.recommendationMode === 'quick' ? 'selected' : ''}>快速</option>
            <option value="balanced" ${state.settings.recommendationMode === 'balanced' ? 'selected' : ''}>均衡</option>
            <option value="patient" ${state.settings.recommendationMode === 'patient' ? 'selected' : ''}>耐心</option>
          </select>
        </div>
        <div class="buttons">
          <button id="sbrh-save" class="good">保存</button>
          <button id="sbrh-refresh-rate">刷新汇率</button>
          <button id="sbrh-close" class="secondary">关闭</button>
        </div>
        <div class="privacy">CSV 记录和匹配状态只保存在当前浏览器的 Steam 域名本地存储中；脚本不会读取密码、Cookie，也不会自动确认出售。市场数据来自你已登录的 Steam 页面，汇率默认来自乌克兰国家银行。</div>
      </div>`;
    document.body.appendChild(backdrop);
    state.settingsModal = backdrop;
    renderSettingsStatus();

    const fileInput = backdrop.querySelector('#sbrh-file');
    backdrop.querySelector('#sbrh-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const { records, warnings } = Core.parseBuffCsv(text);
        await ledgerWrite(() => {
          const merged = Core.mergeRecords(loadJson(APP.recordsKey, state.records), records);
          saveJson(APP.recordsKey, merged);
          state.records = merged;
        });
        renderSettingsStatus();
        toast(`已导入 ${records.length} 条记录${warnings.length ? `，${warnings.length} 条警告` : ''}`, 'success');
        refreshCurrentItem(true);
      } catch (error) {
        toast(`导入失败：${error.message}`, 'error');
      } finally {
        fileInput.value = '';
      }
    });

    backdrop.querySelector('#sbrh-clear').addEventListener('click', async () => {
      if (!confirm('确定清空本地 BUFF 购买记录和匹配状态吗？')) return;
      await ledgerWrite(() => {
        saveJson(APP.assignmentsKey, {});
        saveJson(APP.recordsKey, []);
        state.records = [];
        state.assignments = {};
      });
      renderSettingsStatus();
      refreshCurrentItem(true);
      toast('已清空本地记录');
    });

    backdrop.querySelector('#sbrh-save').addEventListener('click', async () => {
      const ratioLimit = Number(backdrop.querySelector('#sbrh-ratio-limit').value);
      const manualRate = Number(backdrop.querySelector('#sbrh-manual-rate').value);
      if (!Number.isFinite(ratioLimit) || ratioLimit <= 0) return toast('比例底线无效', 'error');
      if (!Number.isFinite(manualRate) || manualRate <= 0) return toast('手动汇率无效', 'error');
      state.settings = {
        ...state.settings,
        ratioLimit,
        rateMode: backdrop.querySelector('#sbrh-rate-mode').value,
        manualUahPerCny: manualRate,
        recommendationMode: backdrop.querySelector('#sbrh-rec-mode').value,
      };
      saveJson(APP.settingsKey, state.settings);
      await getExchangeRate(true).catch(() => null);
      toast('设置已保存', 'success');
      refreshCurrentItem(true);
      renderSettingsStatus();
    });

    backdrop.querySelector('#sbrh-refresh-rate').addEventListener('click', async () => {
      try {
        await getExchangeRate(true);
        renderSettingsStatus();
        refreshCurrentItem(true);
        toast('汇率已刷新', 'success');
      } catch (error) {
        toast(`汇率刷新失败：${error.message}`, 'error');
      }
    });

    backdrop.querySelector('#sbrh-close').addEventListener('click', () => backdrop.remove());
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) backdrop.remove();
    });
  }

  function renderSettingsStatus() {
    const box = state.settingsModal?.querySelector('#sbrh-data-status');
    if (!box) return;
    const active = state.records.filter((record) => !record.used).length;
    const rateText = state.currentRate
      ? `¥1 = ₴${number(state.currentRate.rate, 4)}（${escapeHtml(state.currentRate.source)}${state.currentRate.date ? `，${escapeHtml(state.currentRate.date)}` : ''}）`
      : '汇率尚未载入';
    box.innerHTML = `已保存 <b>${state.records.length}</b> 条购买记录，其中未标记售出 <b>${active}</b> 条。<br>${rateText}`;
  }

  function ensureSellPanel() {
    if (!state.sale?.buyer.isConnected) return null;
    const { dialog, buyer: buyerInput, modern } = state.sale;
    let panel = document.getElementById('sbrh-panel');
    if (panel && dialog.contains(panel)) return panel;
    panel?.remove();

    panel = document.createElement('section');
    panel.id = 'sbrh-panel';
    panel.innerHTML = `
      <div class="sbrh-head">
        <div class="sbrh-title">挂刀比例助手 <span class="muted">v${APP.version}</span></div>
        <div class="sbrh-actions"><button type="button" id="sbrh-panel-refresh">刷新市场</button><button type="button" id="sbrh-panel-settings" class="secondary">设置 / 导入</button></div>
      </div>
      <div id="sbrh-panel-body"></div>`;

    const anchor = modern ? dialog : buyerInput.closest('.market_dialog_input')?.parentElement
      || buyerInput.parentElement?.parentElement
      || dialog.querySelector('.newmodal_content')
      || dialog;
    if (anchor !== dialog && dialog.contains(anchor)) {
      anchor.after(panel);
    } else {
      dialog.appendChild(panel);
    }
    state.panel = panel;

    panel.querySelector('#sbrh-panel-settings').addEventListener('click', openSettings);
    panel.querySelector('#sbrh-panel-refresh').addEventListener('click', () => {
      const item = state.currentItem;
      if (!item) return;
      loadFees(item, true).then(fees => {
        if (state.currentItem === item) { state.fees = fees; renderSellPanel(); }
      });
      fetchAndRenderMarket(true);
    });

    return panel;
  }

  async function refreshCurrentItem(force = false) {
    const panel = ensureSellPanel();
    if (!panel) return;
    const item = getSellDialogItem();
    const itemKey = `${item.assetId}|${item.marketHashName}|${item.localizedName}`;
    const previousKey = state.currentItem
      ? `${state.currentItem.assetId}|${state.currentItem.marketHashName}|${state.currentItem.localizedName}`
      : '';
    if (!force && itemKey === previousKey) {
      renderSellPanel();
      return;
    }

    ++state.marketRequestToken;
    state.currentItem = item;
    state.fees = null;
    loadFees(item).then(fees => {
      if (state.currentItem === item) { state.fees = fees; renderSellPanel(); }
    });
    state.lastAssetId = item.assetId;
    state.marketData = null;
    updateMatches(item);
    await getExchangeRate(false).catch((error) => console.warn(error));
    if (state.currentItem !== item) return;
    renderSellPanel();
    if (state.settings.autoRefreshMarket && Number(uw.g_rgWalletInfo?.wallet_currency) === 18) fetchAndRenderMarket(false);
  }

  function renderSellPanel() {
    const panel = ensureSellPanel();
    const body = panel?.querySelector('#sbrh-panel-body');
    if (!body) return;
    const item = state.currentItem ?? getSellDialogItem();
    if (!state.currentItem) {
      state.currentItem = item;
      updateMatches(item);
    }

    const selectedCost = currentRecord();
    const record = selectedCost?.used ? null : selectedCost;
    if (Number(uw.g_rgWalletInfo?.wallet_currency) !== 18) {
      body.textContent = '需要确认当前钱包为乌克兰格里夫纳（UAH）才能计算比例。';
      return;
    }
    const { buyerMinor, receiveMinor } = getPriceMinorExact();
    const rate = Number(state.currentRate?.rate);
    const ratio = record && Number.isFinite(rate)
      ? Core.calculateRatio(record.priceCny, rate, receiveMinor)
      : null;
    const limit = Number(state.settings.ratioLimit);
    const ratioClass = ratio === null ? '' : ratio <= limit ? 'good' : ratio <= limit + 0.03 ? 'warn' : 'bad';
    const floor = record ? ratioFloorForRecord(record) : null;
    const feeMismatch = state.fees && buyerMinor > 0 && receiveMinor > 0
      && state.fees.netFor(buyerMinor) !== receiveMinor;
    if (floor && feeMismatch) floor.buyerMinor = null;

    const options = state.currentMatches.map(({ record: match, score, exact }) => {
      const selected = match.id === state.selectedRecordId ? 'selected' : '';
      const used = match.used ? ' · 已标记售出' : '';
      const confidence = exact ? '' : ` · 匹配${Math.round(score * 100)}%`;
      return `<option value="${escapeHtml(match.id)}" ${selected}>¥${number(match.priceCny, 2)} · ${escapeHtml(match.purchasedAt)}${used}${confidence}</option>`;
    }).join('');

    let matchHtml;
    if (!state.records.length) {
      matchHtml = '<span class="error">尚未导入 BUFF CSV</span>';
    } else if (!state.currentMatches.length) {
      matchHtml = `<span class="error">未找到“${escapeHtml(item.localizedName)}”的购买记录</span>`;
    } else {
      matchHtml = `<select id="sbrh-record-select"><option value="" disabled ${selectedCost ? '' : 'selected'}>请选择对应的成本记录</option>${options}</select> <button type="button" id="sbrh-toggle-used" class="secondary" ${selectedCost ? '' : 'disabled'}>${selectedCost?.used ? '恢复未售' : '标记已售'}</button>`;
    }

    const currentPriceHtml = ratio === null
      ? '<span class="ratio">—</span><div class="muted">输入“买家支付”价格后显示；需先匹配成本和汇率</div>'
      : `<span class="ratio ${ratioClass}">${ratio.toFixed(3)} ${ratio <= limit ? '✓' : '✕'}</span>
         <div class="muted">成本约 ₴${number(record.priceCny * rate, 2)}；Steam 到账约 ¥${number((receiveMinor / 100) / rate, 2)}</div>`;

    const floorHtml = floor?.buyerMinor
      ? `${formatMinor(floor.buyerMinor)}（到账 ${formatMinor(floor.receiveMinor)}）`
      : floor ? '所需到账 ' + formatMinor(floor.desiredReceiveMinor) + (feeMismatch ? '（费率与出售框不一致）' : '（费率待确认）') : '—';

    const marketHtml = renderMarketSection(record, floor);
    body.innerHTML = `
      <div class="sbrh-grid">
        <div class="label">当前饰品</div><div class="value">${escapeHtml(item.localizedName)}</div>
        <div class="label">BUFF 成本</div><div class="value">${matchHtml}</div>
        <div class="label">实时金额</div><div class="value">买家支付 <b>${formatMinor(buyerMinor)}</b> → 您收款 <b>${formatMinor(receiveMinor)}</b></div>
        <div class="label">实际比例</div><div class="value">${currentPriceHtml}</div>
        <div class="label">${number(limit, 2)} 底线</div><div class="value">${floor?.buyerMinor ? '预计买家支付至少 ' : ''}<b>${floorHtml}</b></div>
        <div class="label">换算汇率</div><div class="value">${state.currentRate ? `¥1 = ₴${number(state.currentRate.rate, 4)} · ${escapeHtml(state.currentRate.source)} ${escapeHtml(state.currentRate.date || '')}` : '<span class="error">未取得汇率</span>'}</div>
      </div>
      ${marketHtml}`;

    const select = body.querySelector('#sbrh-record-select');
    select?.addEventListener('change', () => {
      state.selectedRecordId = select.value;
      saveAssignment();
      renderSellPanel();

    });

    body.querySelector('#sbrh-toggle-used')?.addEventListener('click', async () => {
      const selected = currentRecord();
      if (!selected) return;
      await ledgerWrite(() => {
        const records = loadJson(APP.recordsKey, state.records).map(r => r.id === selected.id ? { ...r, used: !selected.used } : r);
        saveJson(APP.recordsKey, records);
        state.records = records;
      });
      if (state.currentItem) updateMatches(state.currentItem);
      renderSellPanel();
      toast(!selected.used ? '已标记该成本记录为已售' : '已恢复为未售');
    });

    body.querySelectorAll('[data-sbrh-price]').forEach((element) => {
      element.addEventListener('click', () => fillBuyerPrice(Number(element.dataset.sbrhPrice)));
    });
  }

  function renderMarketSection(record, floor) {
    if (!record) {
      return '<div class="sbrh-market muted">匹配到 BUFF 成本后，才会计算推荐价。</div>';
    }
    if (!state.marketData) {
      return state.settings.autoRefreshMarket ? '<div class="sbrh-market muted">正在读取 Steam 当前卖盘与近期成交……</div>'
        : '<div class="sbrh-market muted">点击“刷新市场”读取卖盘。</div>';
    }
    if (state.marketData.error) {
      return `<div class="sbrh-market error">市场数据读取失败：${escapeHtml(state.marketData.error)}</div>`;
    }

    const prices = state.marketData.pricesMinor;
    if (!floor?.buyerMinor) return '<div class="sbrh-market muted">当前缺少可核实的挂价底线，暂不推荐。</div>';
    if (prices.length && floor.buyerMinor > Math.max(...prices)) {
      return '<div class="sbrh-market muted">比例底线高于已读取卖盘，暂不推荐挂价。当前最低 ' + formatMinor(Math.min(...prices)) + '。</div>';
    }
    const recommendations = Core.recommendPrices({
      pricesMinor: prices,
      floorBuyerMinor: floor?.buyerMinor ?? 0,
      historyMedianMinor: state.marketData.historyMedianMinor,
      recentDailyVolume: state.marketData.recentDailyVolume,
      tickMinor: state.marketData.tickMinor,
    });
    state.marketData.recommendations = recommendations;
    const groupsText = recommendations.groups.slice(0, 6)
      .map((group) => `${formatMinor(group.priceMinor)}×${group.count}`)
      .join(' / ');

    const rate = Number(state.currentRate?.rate);
    const cards = [
      ['quick', '快速'],
      ['balanced', '均衡'],
      ['patient', '耐心'],
    ].map(([key, label]) => {
      const buyer = Math.ceil(recommendations[key] / 100) * 100;
      const receive = state.fees.netFor(buyer);
      const ratio = Core.calculateRatio(record.priceCny, rate, receive);
      const active = state.settings.recommendationMode === key ? 'active' : '';
      return `<div class="sbrh-rec ${active}" data-sbrh-price="${buyer}" title="点击填入买家支付">
        <span>${label}</span><b>${formatMinor(buyer)}</b>
        <small>预计到账 ${formatMinor(receive)} · 预计比例 ${ratio?.toFixed(3) ?? '—'}</small>
        <small>${escapeHtml(recommendations.reasons[key])}</small>
      </div>`;
    }).join('');

    const historyText = Number.isFinite(state.marketData.historyMedianMinor)
      ? `近 7 日成交中位约 ${formatMinor(state.marketData.historyMedianMinor)}${Number.isFinite(state.marketData.recentDailyVolume) ? `，估算日成交 ${state.marketData.recentDailyVolume}` : ''}`
      : '近期成交数据不可用，建议仅按当前卖盘深度估算';

    return `<div class="sbrh-market">
      <div><span class="label">当前卖盘：</span>${groupsText || '—'}</div>
      <div class="muted">${historyText}</div>
      <div class="sbrh-recs">${cards}</div>
      <div class="muted" style="margin-top:7px">点击卡片只会填入“买家支付”，不会勾选协议或确认出售。推荐价是排队/让价折中，不保证成交时间。</div>
    </div>`;
  }

  function fillBuyerPrice(minor) {
    const sale = findSaleFields();
    if (!sale || sale.buyer !== state.sale?.buyer || !Number.isFinite(minor) || minor <= 0) return;
    const current = currentRecord();
    const amounts = getPriceMinorExact();
    if (!state.fees || !current || current.used || (amounts.buyerMinor > 0 && amounts.receiveMinor > 0
      && state.fees.netFor(amounts.buyerMinor) !== amounts.receiveMinor)) return;
    const item = getSellDialogItem();
    if (item.assetId !== state.currentItem?.assetId || item.localizedName !== state.currentItem.localizedName) return;
    const input = sale.buyer;
    if (sale.modern) {
      // The currency symbol is a sibling, and React controls the numeric text.
      const price = input.placeholder === '0' ? String(Math.ceil(minor / 100)) : (minor / 100).toFixed(2);
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, price);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
    } else {
      input.value = formatMinor(minor);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      try {
        uw.SellItemDialog?.OnBuyerPriceInputKeyUp?.();
      } catch (error) {
        console.warn('[挂刀助手] 无法调用 Steam 价格联动函数', error);
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '0' }));
      }
    }
    setTimeout(renderSellPanel, 120);
  }

  function parseListingPrices(data, currency) {
    const prices = [];
    for (const listing of Object.values(data?.listinginfo || {})) {
      const converted = listing.converted_price != null && listing.converted_fee != null;
      const id = Number(converted ? listing.converted_currencyid : listing.currencyid);
      if (id !== currency && id !== currency + 2000) continue;
      const base = Number(converted ? listing.converted_price : listing.price);
      const fee = Number(converted ? listing.converted_fee : listing.fee);
      if (Number.isSafeInteger(base) && base > 0 && Number.isSafeInteger(fee) && fee >= 0) prices.push(base + fee);
    }
    if (!prices.length && currency === 18) {
      const template = document.createElement('template');
      template.innerHTML = data?.results_html || data?.listing_html || '';
      for (const node of template.content.querySelectorAll('.market_listing_price_with_fee')) {
        if (!/₴|грн|UAH/i.test(node.textContent)) continue;
        const minor = parseTextPriceMinor(node.textContent);
        if (minor > 0) prices.push(minor);
      }
    }
    return prices.sort((a, b) => a - b);
  }

  function parseTextPriceMinor(text) {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    try {
      const code = getWalletCurrencyCode();
      if (typeof uw.GetPriceValueAsInt === 'function') {
        const value = Number(uw.GetPriceValueAsInt(raw, code));
        if (Number.isFinite(value) && value > 0) return value;
      }
    } catch {}
    const match = raw.replace(/\s/g, '').replace(',', '.').match(/[0-9]+(?:\.[0-9]+)?/);
    return match ? Math.round(Number(match[0]) * 100) : null;
  }

  async function loadMarketQuote(item, currency, count) {
    const encoded = encodeURIComponent(item.marketHashName);
    const params = new URLSearchParams({
      query: '', start: '0', count: String(count), currency: String(currency),
      country: uw.g_strCountryCode || 'UA', language: uw.g_strLanguage || 'schinese',
    });
    const listingPath = '/market/listings/' + item.appid + '/' + encoded;
    const url = state.sale?.modern ? listingPath : listingPath + '/render/?' + params;
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new Error('卖盘 HTTP ' + response.status);
    if (response.headers.get('content-type')?.includes('text/html')) {
      let quote = Core.readMarketPage(await response.text(), item, currency, count);
      if (quote.variantPath) {
        const variant = await fetch(quote.variantPath, { credentials: 'include' });
        if (!variant.ok) throw new Error('细分饰品卖盘 HTTP ' + variant.status);
        quote = Core.readMarketPage(await variant.text(), item, currency, count);
        if (quote.variantPath) throw new Error('Steam 未返回所选磨损的卖盘');
      }
      return quote;
    }
    const pricesMinor = parseListingPrices(await response.json(), currency);
    const historyParams = new URLSearchParams({ appid: String(item.appid), market_hash_name: item.marketHashName });
    const history = await fetch('/market/pricehistory/?' + historyParams, { credentials: 'include' })
      .then(result => result.ok ? result.json() : null).catch(() => null);
    return { pricesMinor, ...Core.parseHistory(Number(history?.ecurrency) === currency ? history : null) };
  }

  async function fetchAndRenderMarket(force = false) {
    const item = state.currentItem ?? getSellDialogItem();
    if (!item.marketHashName) {
      state.marketData = { error: 'Steam 未提供 market_hash_name，无法请求卖盘' };
      renderSellPanel();
      return;
    }

    const requestToken = ++state.marketRequestToken;
    const cache = loadJson(APP.marketCacheKey, {});
    const cacheKey = `${item.appid}|${item.marketHashName}|${uw.g_rgWalletInfo?.wallet_currency ?? 'x'}`;
    if (!force && cache[cacheKey] && Date.now() - cache[cacheKey].fetchedAt < 60 * 1000) {
      state.marketData = cache[cacheKey];
      renderSellPanel();
      return;
    }

    state.marketData = null;
    renderSellPanel();
    try {
      const currency = Number(uw.g_rgWalletInfo?.wallet_currency);
      const count = Math.max(10, Math.min(100, Math.trunc(Number(state.settings.marketCount)) || 20));
      const { pricesMinor, ...history } = await loadMarketQuote(item, currency, count);
      if (requestToken !== state.marketRequestToken) return;
      if (!pricesMinor.length) throw new Error('Steam 返回了空卖盘');
      const groups = Core.groupPrices(pricesMinor);
      const tickMinor = getWalletCurrencyCode() === 'UAH'
        ? 100
        : Core.inferTickMinor(groups, 1);
      const result = {
        pricesMinor,
        tickMinor,
        ...history,
        fetchedAt: Date.now(),
      };
      state.marketData = result;
      cache[cacheKey] = result;
      const keys = Object.keys(cache).sort((a, b) => (cache[b]?.fetchedAt ?? 0) - (cache[a]?.fetchedAt ?? 0));
      for (const oldKey of keys.slice(30)) delete cache[oldKey];
      saveJson(APP.marketCacheKey, cache);
      renderSellPanel();
    } catch (error) {
      if (requestToken !== state.marketRequestToken) return;
      state.marketData = { error: error?.message || String(error), fetchedAt: Date.now() };
      renderSellPanel();
    }
  }

  function poll() {
    const sale = findSaleFields();
    const replaced = sale?.buyer !== state.sale?.buyer || sale?.receive !== state.sale?.receive;
    if (replaced) {
      ++state.marketRequestToken;
      state.panel?.remove();
      state.panel = null;
      state.currentItem = null;
      state.marketData = null;
      state.lastBuyerMinor = null;
      state.lastReceiveMinor = null;
    }
    state.sale = sale;
    if (!sale) return;
    const needsPanel = !state.panel?.isConnected;
    ensureSellPanel();
    const item = getSellDialogItem();
    const changed = !state.currentItem || item.assetId !== state.lastAssetId
      || item.localizedName !== state.currentItem.localizedName || item.marketHashName !== state.currentItem.marketHashName;
    if (changed) refreshCurrentItem(true);
    else if (needsPanel) renderSellPanel();

    const amounts = getPriceMinorExact();
    if (amounts.buyerMinor !== state.lastBuyerMinor || amounts.receiveMinor !== state.lastReceiveMinor) {
      state.lastBuyerMinor = amounts.buyerMinor;
      state.lastReceiveMinor = amounts.receiveMinor;
      renderSellPanel();
    }
  }

  function bootstrap() {
    injectStyles();
    createLauncher();
    getExchangeRate(false).then(renderSettingsStatus).catch(() => null);
    GM_registerMenuCommand?.('打开挂刀助手设置', openSettings);
    const observer = new MutationObserver(() => {
      createLauncher();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('storage', event => {
      if (event.key === APP.recordsKey || event.key === APP.assignmentsKey || event.key === null) {
        state.records = loadJson(APP.recordsKey, []);
        state.assignments = loadJson(APP.assignmentsKey, {});
        renderSettingsStatus();
        if (state.currentItem) { updateMatches(state.currentItem); renderSellPanel(); }
      }
    });
    setInterval(poll, 350);
  }

  bootstrap();
})();
