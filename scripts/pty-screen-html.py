"""Keep the current PTY screen, preserving styles and excluding scrollback."""
from html import escape
from html.parser import HTMLParser
import sys

class Screen(HTMLParser):
    def __init__(self):
        super().__init__(); self.stack = []; self.lines = ['']
    def handle_starttag(self, tag, attrs):
        self.stack.append(dict(attrs).get('style', '') if tag == 'div' else '')
    def handle_endtag(self, tag):
        if self.stack: self.stack.pop()
    def handle_data(self, data):
        if not self.stack: return
        style = ';'.join(self.stack[1:])
        for index, part in enumerate(data.split('\n')):
            if index: self.lines.append('')
            self.lines[-1] += '<span style="' + escape(style, quote=True) + '">' + escape(part) + '</span>'

screen = Screen(); screen.feed(sys.stdin.read())
print('<div style="white-space:pre">' + '\n'.join(screen.lines[-int(sys.argv[1]):]) + '</div>')
