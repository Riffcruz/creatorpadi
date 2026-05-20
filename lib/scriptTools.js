export const defaultText = `# Hi, I'm SnowTech - founder of TallyPadi.
# TallyPadi is built for business owners who want structure without stress.
We all know most businesses do not lose money because they are not selling.
# They lose money because they are not tracking properly.

Sales happen. Stock moves. Debtors owe. Expenses keep coming.

But by the end of the week or month, a lot of business owners still cannot confidently answer:
# How much did we make?
# What sold the most?
# What stock is running low?
# Who is owing me?

# That is exactly what TallyPadi fixes.

# What makes TallyPadi stand out is how simple and direct it is.
Instead of forcing you to learn a complicated app, you can manage your business right from WhatsApp - the same app you already use every day.

You can record sales and expenses, restock items, track debtors and repayments, and request reports - all from WhatsApp, without opening a laptop or setting up a point of sale machine.

And when you want deeper insight, you have a clean, simple, powerful dashboard.

Everything is clearly arranged: sales, inventory, debtors, staff access, and reports, so you understand your business in seconds.

# So TallyPadi is not just another business app.
# It is a WhatsApp-first business management system, backed by a simple dashboard that keeps you on track and in control.

If you run a shop, POS business, mini-mart, pharmacy, supermarket, restaurant, or you are an online vendor, and you want your business to stop running on guesswork:
# Start with TallyPadi.`;

export function normalizeWord(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}']/gu, "")
    .replace(/^'+|'+$/g, "")
    .replace(/'/g, "");
}

export function wordsFromText(text) {
  return String(text || "")
    .replace(/[#*_`[\]]/g, " ")
    .split(/\s+/)
    .map(normalizeWord)
    .filter(Boolean);
}

export function countWords(text) {
  return wordsFromText(text).length;
}

export function parseBlocks(text) {
  const blocks = [];
  let buffer = [];

  const flush = () => {
    if (!buffer.length) return;
    blocks.push(buffer.join("\n").trim());
    buffer = [];
  };

  String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((line) => {
      if (!line.trim()) {
        flush();
        return;
      }
      buffer.push(line);
    });

  flush();
  return blocks;
}

export function plainScriptLine(line) {
  return String(line || "").trim().replace(/^#+\s*/, "");
}

export function splitInlineSegments(line) {
  const source = plainScriptLine(line);
  const segments = [];
  const pattern = /(\*\*.+?\*\*|\[\[.+?\]\])/g;
  let cursor = 0;
  let match;

  while ((match = pattern.exec(source))) {
    if (match.index > cursor) {
      segments.push({ type: "text", text: source.slice(cursor, match.index) });
    }

    const token = match[0];
    if (token.startsWith("**")) {
      segments.push({ type: "strong", text: token.slice(2, -2) });
    } else {
      segments.push({ type: "cue", text: token.slice(2, -2) });
    }
    cursor = match.index + token.length;
  }

  if (cursor < source.length) {
    segments.push({ type: "text", text: source.slice(cursor) });
  }

  return segments.length ? segments : [{ type: "text", text: source }];
}

export function buildScriptIndex(blocks) {
  const words = [];
  const ranges = blocks.map((block, paragraphIndex) => {
    const start = words.length;
    const cleanBlock = block.split("\n").map(plainScriptLine).join(" ");
    wordsFromText(cleanBlock).forEach((word) => {
      words.push({ word, paragraphIndex });
    });
    return { index: paragraphIndex, start, end: words.length };
  });

  return { words, ranges };
}

function wordDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 3;

  let edits = 0;
  let left = 0;
  let right = 0;

  while (left < a.length && right < b.length) {
    if (a[left] === b[right]) {
      left += 1;
      right += 1;
      continue;
    }

    edits += 1;
    if (edits > 1) return edits;

    if (a.length > b.length) left += 1;
    else if (b.length > a.length) right += 1;
    else {
      left += 1;
      right += 1;
    }
  }

  if (left < a.length || right < b.length) edits += 1;
  return edits;
}

function wordsSimilar(heard, scripted) {
  if (heard === scripted) return true;
  if (heard.length < 5 || scripted.length < 5) return false;
  return wordDistance(heard, scripted) <= 1;
}

export function findParagraphRange(ranges, wordIndex) {
  return ranges.find((range) => (
    wordIndex >= range.start && wordIndex <= Math.max(range.start, range.end - 1)
  )) || ranges[ranges.length - 1];
}

export function matchTranscriptToScript(transcript, scriptIndex, options = {}) {
  const scriptWords = scriptIndex.words;
  if (!scriptWords.length) return null;

  const heard = wordsFromText(transcript).slice(-16);
  if (!heard.length) return null;

  const anchors = [
    options.cursorWord || 0,
    options.progressWord || 0,
    options.activeRange?.start
  ].filter((value) => Number.isFinite(value));

  const anchorMin = Math.min(...anchors);
  const anchorMax = Math.max(...anchors);
  
  // Strongly restrict backward search to prevent jumping to repeated words in past sentences
  const searchStart = Math.max(0, anchorMax - 12);
  // Restrict forward search to 45 words so it doesn't randomly jump paragraphs if a common phrase is repeated later in the script
  const searchEnd = Math.min(scriptWords.length - 1, anchorMax + 45);
  let best = null;

  for (let end = searchStart; end <= searchEnd; end += 1) {
    const maxLen = Math.min(heard.length, 12, end + 1);
    for (let len = maxLen; len >= 2; len -= 1) {
      let matches = 0;
      let exact = 0;

      for (let offset = 0; offset < len; offset += 1) {
        const heardWord = heard[heard.length - len + offset];
        const scriptWord = scriptWords[end - len + 1 + offset]?.word;
        if (!scriptWord) continue;
        if (wordsSimilar(heardWord, scriptWord)) {
          matches += 1;
          if (heardWord === scriptWord) exact += 1;
        }
      }

      const confidence = matches / len;
      const strongEnough = len <= 2 ? confidence === 1 : confidence >= 0.66;
      if (!strongEnough) continue;

      const distance = Math.min(...anchors.map((anchor) => Math.abs((end + 1) - anchor)));
      // Increased distance penalty to strongly prefer matching words near the current cursor
      const score = (confidence * 100) + (len * 8) + exact - (distance * 0.45);
      if (!best || score > best.score) {
        best = { wordIndex: end + 1, confidence, matchedWords: len, score };
      }
    }
  }

  return best;
}

export function parseSegments(text) {
  const blocks = parseBlocks(text);
  const segments = [];
  let idCounter = 0;

  blocks.forEach((block) => {
    block.split("\n").forEach((line) => {
      const trimmed = plainScriptLine(line);
      if (!trimmed) return;
      const cleanWords = wordsFromText(trimmed);
      if (!cleanWords.length) return;
      
      segments.push({
        id: `segment-${idCounter++}`,
        originalText: line,
        cleanText: cleanWords.join(" "),
        words: cleanWords,
      });
    });
  });

  return segments;
}

export function matchSlidingWindow(transcript, segments, currentIndex) {
  if (!transcript || !segments.length) return null;
  const transcriptWords = wordsFromText(transcript);
  if (!transcriptWords.length) return null;

  // Check [currentIndex - 1, currentIndex, currentIndex + 1, currentIndex + 2]
  const start = Math.max(0, currentIndex - 1);
  const end = Math.min(segments.length - 1, currentIndex + 2);
  
  let bestMatch = null;
  let bestScore = 0;

  for (let i = start; i <= end; i++) {
    const segment = segments[i];
    if (!segment.words.length) continue;

    // Calculate Jaccard Similarity (intersection / union)
    const setA = new Set(transcriptWords);
    const setB = new Set(segment.words);
    
    let intersection = 0;
    setA.forEach((word) => {
      if (setB.has(word)) {
        intersection++;
      } else {
        // Allow slightly fuzzy match for single character differences
        for (const segWord of setB) {
          if (wordDistance(word, segWord) <= 1) {
            intersection++;
            break;
          }
        }
      }
    });

    const union = setA.size + setB.size - intersection;
    const score = union === 0 ? 0 : intersection / union;

    if (score > bestScore) {
      bestScore = score;
      bestMatch = i;
    }
  }

  // Threshold of 30% for fuzzy word matching
  if (bestScore > 0.30) {
    return { index: bestMatch, score: bestScore };
  }

  return null;
}

