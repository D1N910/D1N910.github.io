// 记忆贴纸：粘贴内容 -> 随机遮罩 -> 默写 -> 答对移除 / 错三次揭开
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var sourceEl = $('mask-source');
  var previewEl = $('mask-preview');
  var coverBtn = $('mask-cover');
  var exampleBtn = $('mask-example');
  var clearBtn = $('mask-clear');
  var ratioEl = $('mask-ratio');
  var ratioValueEl = $('mask-ratio-value');
  var typeEl = $('mask-type');
  var progressEl = $('mask-progress');
  var statusEl = $('mask-status');
  var modalEl = $('mask-modal');
  var overlayEl = $('mask-overlay');
  var answerEl = $('mask-answer');
  var submitBtn = $('mask-submit');
  var cancelBtn = $('mask-cancel');
  var hintEl = $('mask-modal-hint');
  var feedbackEl = $('mask-modal-feedback');

  if (!sourceEl || !previewEl || !coverBtn || !modalEl) return;

  var state = {
    renderedHTML: '',
    pastedHTML: '',
    lastPasteText: '',
    pasting: false,
    type: '尚未识别',
    total: 0,
    revealed: 0,
    currentSticker: null,
    timer: null
  };

  var EMPTY_HTML = '<p class="mask-empty">先在上面粘贴或输入内容，再点「覆盖」。</p>';

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 粘贴进 textarea 的富文本只能从 text/html 里拿，单独存一份
  sourceEl.addEventListener('paste', function (e) {
    var html = e.clipboardData && e.clipboardData.getData('text/html');
    state.pastedHTML = html && /<(p|div|br|h[1-6]|ul|ol|li|table|blockquote|pre|span|strong|b|em|a|code)\b/i.test(html) ? html : '';
    // 粘贴时浏览器会紧跟着触发 input，先标记为粘贴中，避免误判为用户改动
    state.pasting = true;
    setTimeout(function () {
      state.pasting = false;
      state.lastPasteText = sourceEl.value;
      renderPreview();
    }, 0);
  });

  sourceEl.addEventListener('input', function () {
    if (state.pastedHTML && !state.pasting && sourceEl.value !== state.lastPasteText) state.pastedHTML = '';
    clearTimeout(state.timer);
    state.timer = setTimeout(renderPreview, 250);
  });

  function sanitizeHTML(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var bad = doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,svg,math');
    Array.prototype.forEach.call(bad, function (el) { el.remove(); });
    Array.prototype.forEach.call(doc.querySelectorAll('*'), function (el) {
      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase();
        var value = attr.value.trim().toLowerCase();
        var isJSURL = (name === 'href' || name === 'src') && /^(javascript|data):/.test(value);
        if (name.indexOf('on') === 0 || name === 'srcdoc' || isJSURL) el.removeAttribute(attr.name);
        if (name === 'style' && /url\s*\(|expression\s*\(/.test(value)) el.removeAttribute(attr.name);
      });
    });
    return doc.body.innerHTML;
  }

  function looksLikeMarkdown(text) {
    var patterns = [
      /^\s{0,3}#{1,6}\s+\S/m,
      /^\s{0,3}```/m,
      /\*\*[^*\n]+\*\*|__[^_\n]+__/,
      /^\s{0,3}>\s?\S/m,
      /^\s{0,3}(?:[-*+]|\d+\.)\s+\S/m,
      /!?\[[^\]\n]+\]\([^)\n]+\)/,
      /^\s{0,3}\|.*\|\s*$/m,
      /^\s{0,3}(?:---|\*\*\*|___)\s*$/m
    ];
    return patterns.some(function (p) { return p.test(text); });
  }

  function inlineMD(s) {
    var codes = [];
    var out = escapeHTML(s);
    out = out.replace(/`([^`\n]+)`/g, function (m, c) {
      codes.push(c);
      return '\u0000CODE' + (codes.length - 1) + '\u0000';
    });
    function safeURL(url) { return /^(https?:|mailto:|\/|#)/i.test(url) ? url : '#'; }
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, url) {
      return '<img src="' + safeURL(url) + '" alt="' + alt + '">';
    });
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, text, url) {
      return '<a href="' + safeURL(url) + '" target="_blank" rel="noopener">' + text + '</a>';
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    out = out.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
    out = out.replace(/\u0000CODE(\d+)\u0000/g, function (m, i) {
      return '<code>' + escapeHTML(codes[Number(i)]) + '</code>';
    });
    return out;
  }

  function markdownToHTML(src) {
    var lines = src.replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var listType = null;
    var i = 0;

    function closeList() {
      if (listType) { out.push('</' + listType + '>'); listType = null; }
    }

    function isBlockStart(line) {
      return /^\s{0,3}(#{1,6}\s|>|```|[-*+]\s|\d+\.\s|\|)/.test(line) ||
        /^\s{0,3}(?:---|\*\*\*|___)\s*$/.test(line);
    }

    while (i < lines.length) {
      var line = lines[i];

      if (/^\s*```/.test(line)) {
        closeList();
        var lang = line.trim().slice(3).trim();
        var buf = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push('<pre><code' + (lang ? ' class="language-' + escapeHTML(lang) + '"' : '') + '>' +
          escapeHTML(buf.join('\n')) + '</code></pre>');
        continue;
      }

      if (/^\s*$/.test(line)) { closeList(); i++; continue; }

      var h = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
      if (h) {
        closeList();
        var n = h[1].length;
        out.push('<h' + n + '>' + inlineMD(h[2]) + '</h' + n + '>');
        i++;
        continue;
      }

      if (/^\s{0,3}(?:---|\*\*\*|___)\s*$/.test(line)) {
        closeList(); out.push('<hr>'); i++;
        continue;
      }

      if (/^\s{0,3}>\s?/.test(line)) {
        closeList();
        var quote = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++;
        }
        out.push('<blockquote>' + markdownToHTML(quote.join('\n')) + '</blockquote>');
        continue;
      }

      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        closeList();
        function parseRow(r) {
          return r.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); });
        }
        var head = parseRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(parseRow(lines[i])); i++; }
        out.push('<table><thead><tr>' + head.map(function (c) { return '<th>' + inlineMD(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>' + rows.map(function (r) {
            return '<tr>' + r.map(function (c) { return '<td>' + inlineMD(c) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table>');
        continue;
      }

      var ul = line.match(/^\s{0,3}[-*+]\s+(.*)$/);
      var ol = line.match(/^\s{0,3}\d+\.\s+(.*)$/);
      if (ul || ol) {
        var type = ul ? 'ul' : 'ol';
        if (listType !== type) { closeList(); out.push('<' + type + '>'); listType = type; }
        out.push('<li>' + inlineMD((ul || ol)[1]) + '</li>');
        i++;
        continue;
      }

      closeList();
      var para = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
        para.push(lines[i]); i++;
      }
      out.push('<p>' + para.map(inlineMD).join('<br>') + '</p>');
    }
    closeList();
    return out.join('\n');
  }

  function plainToHTML(text) {
    return text.split(/\n{2,}/).map(function (p) {
      return '<p>' + escapeHTML(p).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  function updateProgress() {
    progressEl.textContent = '贴纸 ' + state.revealed + ' / ' + state.total;
    coverBtn.disabled = !state.renderedHTML || !modalEl.hidden;
  }

  function renderPreview() {
    var text = sourceEl.value;
    if (!text.trim() && !state.pastedHTML) {
      state.renderedHTML = '';
      state.type = '尚未识别';
      previewEl.innerHTML = EMPTY_HTML;
      statusEl.textContent = '';
      typeEl.textContent = state.type;
      state.total = 0; state.revealed = 0;
      updateProgress();
      return;
    }

    if (state.pastedHTML) {
      state.renderedHTML = sanitizeHTML(state.pastedHTML);
      state.type = '富文本';
    } else if (looksLikeMarkdown(text)) {
      state.renderedHTML = markdownToHTML(text);
      state.type = 'Markdown';
    } else {
      state.renderedHTML = plainToHTML(text);
      state.type = '纯文本';
    }

    previewEl.innerHTML = state.renderedHTML;
    typeEl.textContent = '已识别：' + state.type;
    statusEl.textContent = '';
    state.total = 0; state.revealed = 0;
    updateProgress();
  }

  function collectTokens(nodes) {
    var tokens = [];
    var re = /[\u3400-\u9fff]+|[A-Za-z0-9]+(?:[._'-][A-Za-z0-9]+)*/gu;
    nodes.forEach(function (node) {
      var text = node.nodeValue;
      var m;
      while ((m = re.exec(text)) !== null) {
        var word = m[0];
        if (/^[\u3400-\u9fff]+$/.test(word)) {
          var idx = 0;
          while (idx < word.length) {
            var size = Math.random() < 0.5 ? 2 : 3;
            tokens.push({ node: node, start: m.index + idx, text: word.slice(idx, idx + size) });
            idx += size;
          }
        } else {
          tokens.push({ node: node, start: m.index, text: word });
        }
      }
      re.lastIndex = 0;
    });
    return tokens;
  }

  function makeSticker(answer) {
    var el = document.createElement('span');
    el.className = 'mask-sticker';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', '点击填写贴纸下的内容');
    el.dataset.answer = answer;
    el.dataset.misses = '0';
    el.textContent = '?';
    el.addEventListener('click', function () { openModal(el); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openModal(el); }
    });
    return el;
  }

  function cover() {
    if (!state.renderedHTML) renderPreview();
    if (!state.renderedHTML) return;

    previewEl.innerHTML = state.renderedHTML;
    statusEl.textContent = '';

    var walker = document.createTreeWalker(previewEl, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        while (p && p !== previewEl) {
          if (p.tagName === 'PRE' || p.tagName === 'CODE' || p.hasAttribute('data-no-mask')) {
            return NodeFilter.FILTER_REJECT;
          }
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    var tokens = collectTokens(nodes);
    if (!tokens.length) {
      state.total = 0; state.revealed = 0;
      updateProgress();
      statusEl.textContent = '没有可遮罩的文字';
      return;
    }

    // 洗牌后取前 N 个，保证每次都是新一轮随机
    var shuffled = tokens.slice();
    for (var i = shuffled.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
    }
    var ratio = Number(ratioEl.value) / 100;
    var count = Math.min(80, Math.max(1, Math.round(tokens.length * ratio)));
    var chosen = new Set(shuffled.slice(0, count));

    var byNode = new Map();
    tokens.forEach(function (t) {
      if (!byNode.has(t.node)) byNode.set(t.node, []);
      byNode.get(t.node).push(t);
    });

    byNode.forEach(function (list, node) {
      list.sort(function (a, b) { return a.start - b.start; });
      var text = node.nodeValue;
      var frag = document.createDocumentFragment();
      var last = 0;
      list.forEach(function (t) {
        if (t.start < last) return;
        if (t.start > last) frag.appendChild(document.createTextNode(text.slice(last, t.start)));
        frag.appendChild(chosen.has(t) ? makeSticker(t.text) : document.createTextNode(t.text));
        last = t.start + t.text.length;
      });
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });

    state.total = chosen.size;
    state.revealed = 0;
    updateProgress();
    statusEl.textContent = '新一轮覆盖完成，点贴纸开始默写';
  }

  function showFeedback(msg, isError) {
    feedbackEl.textContent = msg;
    feedbackEl.className = 'mask-modal-feedback' + (isError ? ' mask-error' : '');
  }

  function openModal(el) {
    state.currentSticker = el;
    answerEl.value = '';
    var len = el.dataset.answer.length;
    hintEl.textContent = '贴纸下共 ' + len + ' 个字符；连续答错 3 次会自动揭开。';
    showFeedback('', false);
    modalEl.hidden = false;
    updateProgress();
    answerEl.focus();
  }

  function closeModal() {
    modalEl.hidden = true;
    state.currentSticker = null;
    updateProgress();
  }

  function normalize(s) {
    return String(s).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function reveal(el, auto) {
    if (!el || !el.parentNode) return;
    var span = document.createElement('span');
    span.className = 'mask-revealed' + (auto ? ' mask-auto' : '');
    span.textContent = el.dataset.answer;
    el.parentNode.replaceChild(span, el);
    state.revealed++;
    updateProgress();
  }

  function shake(cls) {
    var card = modalEl.querySelector('.mask-modal-card');
    card.classList.remove(cls);
    void card.offsetWidth;
    card.classList.add(cls);
    setTimeout(function () { card.classList.remove(cls); }, 350);
  }

  function submit() {
    var el = state.currentSticker;
    if (!el) return;
    var val = normalize(answerEl.value);
    if (!val) { showFeedback('先输入内容再提交', true); return; }

    if (val === normalize(el.dataset.answer)) {
      reveal(el, false);
      closeModal();
      statusEl.textContent = '答对了，贴纸已撕掉';
      return;
    }

    var misses = Number(el.dataset.misses || 0) + 1;
    el.dataset.misses = String(misses);
    if (misses >= 3) {
      reveal(el, true);
      closeModal();
      statusEl.textContent = '连续答错 3 次，贴纸已自动揭开';
    } else {
      showFeedback('还不对，再想想（已错 ' + misses + ' 次，第 3 次自动揭开）', true);
      answerEl.select();
      shake('mask-wrong');
      el.classList.add('mask-wrong');
      setTimeout(function () { el.classList.remove('mask-wrong'); }, 350);
    }
  }

  coverBtn.addEventListener('click', cover);
  exampleBtn.addEventListener('click', function () {
    sourceEl.value = [
      '# 记忆贴纸示例',
      '',
      'RAG 的全称是 **Retrieval-Augmented Generation**，中文叫「检索增强生成」。',
      '',
      '流程分三步：',
      '1. 把文档切成块并向量化，存进向量数据库。',
      '2. 用户提问时先检索相关块。',
      '3. 把检索结果和问题一起交给大模型生成答案。',
      '',
      '> 贴纸只遮住文字，不会改动原文。'
    ].join('\n');
    state.pastedHTML = '';
    state.lastPasteText = '';
    renderPreview();
    cover();
  });
  clearBtn.addEventListener('click', function () {
    sourceEl.value = '';
    state.pastedHTML = '';
    state.lastPasteText = '';
    renderPreview();
  });
  ratioEl.addEventListener('input', function () {
    ratioValueEl.textContent = ratioEl.value + '%';
  });

  submitBtn.addEventListener('click', submit);
  cancelBtn.addEventListener('click', closeModal);
  overlayEl.addEventListener('click', closeModal);
  answerEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modalEl.hidden) closeModal();
  });

  renderPreview();
})();
