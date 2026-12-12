// Clickable links in the terminal: the link at a row's column, and which links
// open. The Mac's rules, ported (app/Sources/Reflex/AgentPopout.swift:1132,
// :1164): an OSC 8 hyperlink's own payload first, else a URL printed on the
// row; sentence punctuation after one is not part of it, and a closing bracket
// is only part of it when the link opened one; and only a web, file or mailto
// link opens, since an OSC 8 payload may name any scheme (:1166).
//
// Pure, no DOM: linux/tests/term-links.test.mjs loads it in a vm the way
// index.html does, and web/term.js asks it for the cell a tap lands on.
;(function () {
  // What the Mac opens (AgentPopout.swift:1169). A row's text can only hold the
  // first three; a payload can hold any, which is why opens() guards both.
  var SCHEMES = ['http', 'https', 'file', 'mailto']
  // What a link printed on a row can be made of (AgentPopout.swift:1164).
  // Brackets and parentheses are in it and stripped after, by trim().
  var URL_RE = /(?:https?|file):\/\/[A-Za-z0-9\-._~:\/?#[\]@!$&'()*+,;=%]+/gi
  // Single-match regex for xterm-addon-web-links (which does not call trim()):
  // matches http/https/file URLs (case-insensitive), keeps balanced (...) and
  // [...] pairs, and excludes trailing sentence punctuation and unmatched ) / ].
  var WEB_LINK_RE =
    /(?:https?|file):\/\/(?:[A-Za-z0-9\-._~:\/?#@!$&'*+,;=%]|\([A-Za-z0-9\-._~:\/?#@!$&'*+,;=%]*\)|\[[A-Za-z0-9\-._~:\/?#@!$&'*+,;=%]*\])*(?:[A-Za-z0-9\-_~\/#@$&*+=%]|\([A-Za-z0-9\-._~:\/?#@!$&'*+,;=%]*\)|\[[A-Za-z0-9\-._~:\/?#@!$&'*+,;=%]*\])/i
  var PUNCT = '.,;:!?\'"'

  function count(s, ch) {
    var n = 0
    for (var i = 0; i < s.length; i++) if (s.charAt(i) === ch) n++
    return n
  }

  // A scheme this opens, compared lowercased as the Mac does: "HTTPS://x" opens,
  // "javascript:alert(1)" and "data:text/html,..." do not.
  function opens(url) {
    var m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(String(url == null ? '' : url))
    return !!m && SCHEMES.indexOf(m[1].toLowerCase()) >= 0
  }

  // A link with the sentence punctuation after it off: "see https://x/y)." is
  // https://x/y. A closing ")" comes off only when the link holds no "(" to
  // match it, and "]" only when it holds no "[".
  function trim(url) {
    var s = String(url == null ? '' : url)
    for (;;) {
      var last = s.slice(-1)
      if (last === '') return ''
      if (PUNCT.indexOf(last) >= 0) {
        s = s.slice(0, -1)
        continue
      }
      if (last === ')' && count(s, '(') < count(s, ')')) {
        s = s.slice(0, -1)
        continue
      }
      if (last === ']' && s.indexOf('[') < 0) {
        s = s.slice(0, -1)
        continue
      }
      return s
    }
  }

  // The link under a column of one row's text, or "" when there is none. One
  // character per cell on the row, so a match's offset is its column, and the
  // column has to be inside the link once its punctuation came off.
  function urlOn(text, col) {
    var row = String(text == null ? '' : text)
    URL_RE.lastIndex = 0
    var m
    while ((m = URL_RE.exec(row))) {
      var url = trim(m[0])
      if (url !== '' && col >= m.index && col < m.index + url.length && opens(url)) return url
      if (m[0] === '') URL_RE.lastIndex++
    }
    return ''
  }

  // An OSC 8 cell payload is "id;url" (AgentPopout.swift:1139): the URL is what
  // follows the first ";" (no punctuation comes off it there), and it opens only
  // if its scheme is one the Mac opens.
  function payloadUrl(payload) {
    var s = typeof payload === 'string' ? payload : ''
    var semi = s.indexOf(';')
    if (semi < 0) return ''
    var url = s.slice(semi + 1)
    return opens(url) ? url : ''
  }

  window.ReflexLinks = {
    opens: opens,
    trim: trim,
    urlOn: urlOn,
    payloadUrl: payloadUrl,
    WEB_LINK_RE: WEB_LINK_RE,
  }
})()
