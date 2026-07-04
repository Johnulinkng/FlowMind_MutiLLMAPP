import { JSDOM } from 'jsdom';
const dom = new JSDOM();
global.window = dom.window;
global.document = dom.window.document;
global.DOMParser = dom.window.DOMParser;
global.HTMLElement = dom.window.HTMLElement;
global.MutationObserver = dom.window.MutationObserver;
global.Node = dom.window.Node;

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { Markdown } from '@tiptap/markdown';

const testCases = [
  {
    name: 'Nested lists',
    markdown: `- Item 1\n  - Subitem 1.1\n  - Subitem 1.2\n- Item 2`
  },
  {
    name: 'Bold and italic overlap',
    markdown: `This is **bold and *italic* together** in a sentence.`
  },
  {
    name: 'Links and ordered lists',
    markdown: `1. First item with a [link](https://example.com)\n2. Second item`
  },
  {
    name: 'Underline and bold',
    markdown: `Some <u>**underlined bold**</u> text.`
  }
];

let allPassed = true;

console.log('--- Testing Tiptap Markdown Round-trip ---');

testCases.forEach((tc) => {
  const editor = new Editor({
    extensions: [StarterKit, Underline, Markdown],
    content: tc.markdown,
  });
  
  const result = editor.storage.markdown.getMarkdown();
  
  const isMatch = result.trim() === tc.markdown.trim();
  
  if (isMatch) {
    console.log(`[PASS] ${tc.name}`);
  } else {
    console.log(`[FAIL] ${tc.name}`);
    console.log(`  Expected: ${JSON.stringify(tc.markdown)}`);
    console.log(`  Actual:   ${JSON.stringify(result)}`);
    allPassed = false;
  }
  
  editor.destroy();
});

if (!allPassed) {
  process.exit(1);
} else {
  console.log('All round-trip tests passed!');
}
