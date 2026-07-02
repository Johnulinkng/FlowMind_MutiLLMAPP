import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from 'tiptap-markdown';
import { JSDOM } from 'jsdom';

const dom = new JSDOM();
global.window = dom.window;
global.document = dom.window.document;
global.DOMParser = dom.window.DOMParser;
global.Node = dom.window.Node;

const editor = new Editor({
  extensions: [StarterKit, Markdown],
  content: ''
});

editor.commands.setContent('**bold**');

console.log('HTML from setContent:', editor.getHTML());
console.log('Markdown from getMarkdown:', editor.storage.markdown.getMarkdown());
