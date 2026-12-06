import { test } from "node:test";
import assert from "node:assert/strict";
import { parseKeys, parseVimrc, vimrcLines } from "../../web/plugins/vim/vimrc.js";

// The maps the lines make, as lhs → [rhs, noremap].
function mapsOf(...lines) {
  return Object.fromEntries(parseVimrc(lines).maps.map(({ lhs, rhs, noremap }) => [lhs.join(" "), [rhs, noremap]]));
}

function assertProblem(lines, message) {
  assert.throws(() => parseVimrc(lines), { name: "Error", message });
}

test("the vimrc option may be missing, one string of lines, or a list of lines", () => {
  assert.deepEqual(vimrcLines(undefined), []);
  assert.deepEqual(vimrcLines("nmap n j\r\nlet mapleader = \",\"\n\nset tm=200"), [
    "nmap n j",
    'let mapleader = ","',
    "",
    "set tm=200",
  ]);
  assert.deepEqual(vimrcLines(""), [""]);
  assert.deepEqual(vimrcLines(["nmap n j", "", "set tm=200"]), ["nmap n j", "", "set tm=200"]);
  assert.deepEqual(vimrcLines([]), []);
});

test("a vimrc option that isn't a string or a list of strings is refused", () => {
  for (const option of [null, 42, true, { lines: [] }, ["nmap n j", 3], [null]]) {
    assert.throws(() => vimrcLines(option), { name: "Error", message: "the vimrc option must be a string or a list of strings" });
  }
});

test("the string and list forms read the same", () => {
  const lines = ['let mapleader = " "', "nnoremap <leader>i :go-to-inbox<CR>", "set timeoutlen=300"];
  assert.deepEqual(parseVimrc(vimrcLines(lines.join("\n"))), parseVimrc(vimrcLines(lines)));
  assert.deepEqual(parseVimrc(vimrcLines(lines.join("\r\n"))), parseVimrc(vimrcLines(lines)));
});

test("an empty vimrc has no maps and a timeoutlen of 1000", () => {
  assert.deepEqual(parseVimrc([]), { maps: [], timeoutlen: 1000 });
});

test("nmap and map make recursive maps, nnoremap and noremap non-recursive ones", () => {
  assert.deepEqual(parseVimrc(["nmap a j", "map b k", "nnoremap c gg", "noremap d G"]).maps, [
    { lhs: ["a"], rhs: { keys: ["j"] }, noremap: false },
    { lhs: ["b"], rhs: { keys: ["k"] }, noremap: false },
    { lhs: ["c"], rhs: { keys: ["g", "g"] }, noremap: true },
    { lhs: ["d"], rhs: { keys: ["G"] }, noremap: true },
  ]);
});

test("blank lines, comments, leading whitespace and leading colons are skipped", () => {
  const lines = ["", "   ", '" a comment', '   " an indented comment', ":nmap a j", "  :: nnoremap b k", "\t:\tnmap c G"];
  assert.deepEqual(mapsOf(...lines), {
    a: [{ keys: ["j"] }, false],
    b: [{ keys: ["k"] }, true],
    c: [{ keys: ["G"] }, false],
  });
});

test("<silent>, in any case, is accepted and ignored", () => {
  assert.deepEqual(mapsOf("nnoremap <silent> a j", "nmap <SILENT> b k", "map <Silent><silent> c G", "noremap <silent>d gg"), {
    a: [{ keys: ["j"] }, true],
    b: [{ keys: ["k"] }, false],
    c: [{ keys: ["G"] }, false],
    d: [{ keys: ["g", "g"] }, true],
  });
});

test("the lhs is the first word and the rhs the rest of the line, trimmed, its spaces as <Space>", () => {
  assert.deepEqual(mapsOf("nmap  ,s   a b  c  "), { ", s": [{ keys: ["a", "<Space>", "b", "<Space>", "<Space>", "c"] }, false] });
});

test("<Nop> as the whole rhs, in any case, maps to nothing", () => {
  assert.deepEqual(mapsOf("nnoremap a <Nop>", "nmap b <NOP>", "nnoremap c <nop>j"), {
    a: [{ nop: true }, true],
    b: [{ nop: true }, false],
    c: [{ keys: ["<", "n", "o", "p", ">", "j"] }, true],
  });
});

test(":id<CR> as the whole rhs runs the command with that id", () => {
  assert.deepEqual(mapsOf("nnoremap a :go-to-inbox<CR>", "nmap b :vim.next-thread<cr>", "nnoremap c :reply<Cr>j", "nnoremap d :<CR>"), {
    a: [{ command: "go-to-inbox" }, true],
    b: [{ command: "vim.next-thread" }, false],
    c: [{ keys: [":", "r", "e", "p", "l", "y", "<CR>", "j"] }, true],
    d: [{ keys: [":", "<CR>"] }, true],
  });
});

test("mapping an lhs again replaces its map", () => {
  assert.deepEqual(parseVimrc(["nmap a j", "nmap b k", "nnoremap a G"]).maps, [
    { lhs: ["a"], rhs: { keys: ["G"] }, noremap: true },
    { lhs: ["b"], rhs: { keys: ["k"] }, noremap: false },
  ]);
});

test("unmap and nunmap remove a map", () => {
  assert.deepEqual(mapsOf("nmap a j", "nmap b k", "nmap <C-x> G", "unmap a", "nunmap <c-X>"), { b: [{ keys: ["k"] }, false] });
});

test("mapclear and nmapclear remove every map", () => {
  assert.deepEqual(mapsOf("nmap a j", "nmap b k", "mapclear", "nmap c G"), { c: [{ keys: ["G"] }, false] });
  assert.deepEqual(mapsOf("nmap a j", "nmapclear"), {});
});

test("the leader is a backslash until let mapleader sets another", () => {
  assert.deepEqual(mapsOf("nmap <leader>a j", 'let mapleader = ","', "nmap <Leader>b k"), {
    "\\ a": [{ keys: ["j"] }, false],
    ", b": [{ keys: ["k"] }, false],
  });
});

test("<Leader> stands for the leader in effect when its line is read, in the lhs and the rhs", () => {
  const lines = ['let mapleader = ","', "nmap <leader>a <leader>b", 'let g:mapleader = ";"', "nmap <LEADER>b j", "unmap ,a"];
  assert.deepEqual(mapsOf(...lines), { "; b": [{ keys: ["j"] }, false] });
});

test("let mapleader takes a double- or single-quoted string of one key", () => {
  const leaderOf = (line) => parseVimrc([line, "nmap <leader> j"]).maps[0].lhs;
  assert.deepEqual(leaderOf('let mapleader = ","'), [","]);
  assert.deepEqual(leaderOf('let mapleader=","'), [","]);
  assert.deepEqual(leaderOf('let g:mapleader =";"'), [";"]);
  assert.deepEqual(leaderOf('let mapleader = " "'), ["<Space>"]);
  assert.deepEqual(leaderOf('let mapleader = "\\<Space>"'), ["<Space>"]);
  assert.deepEqual(leaderOf('let mapleader = "\\<c-x>"'), ["<C-x>"]);
  assert.deepEqual(leaderOf('let mapleader = "\\<lt>"'), ["<"]);
  assert.deepEqual(leaderOf('let mapleader = "\\\\"'), ["\\"]);
  assert.deepEqual(leaderOf('let mapleader = "\\""'), ['"']);
  assert.deepEqual(leaderOf('let mapleader = "<"'), ["<"]);
  assert.deepEqual(leaderOf("let mapleader = ','"), [","]);
  assert.deepEqual(leaderOf("let mapleader = '\\'"), ["\\"]);
  assert.deepEqual(leaderOf("let mapleader = ''''"), ["'"]);
  assert.deepEqual(leaderOf("let mapleader = ' '"), ["<Space>"]);
});

test("set timeoutlen and set tm set the timeout in milliseconds", () => {
  assert.equal(parseVimrc(["set timeoutlen=500"]).timeoutlen, 500);
  assert.equal(parseVimrc(["set tm=0"]).timeoutlen, 0);
  assert.equal(parseVimrc(["set tm=250", "set timeoutlen=2000"]).timeoutlen, 2000);
});

test("an unsupported command is named, with its line number counted from 1", () => {
  assertProblem(["nmap a j", "", '" comment', "imap jk <Esc>"], "vimrc line 4: imap isn't supported");
  assertProblem(["inoremap jk <Esc>"], "vimrc line 1: inoremap isn't supported");
  assertProblem(["nm a j"], "vimrc line 1: nm isn't supported");
  assertProblem(["map! a j"], "vimrc line 1: map! isn't supported");
  assertProblem(["syntax on"], "vimrc line 1: syntax isn't supported");
});

test("a map argument other than <silent> is named as written", () => {
  for (const argument of ["<buffer>", "<nowait>", "<expr>", "<unique>", "<script>", "<special>", "<Buffer>", "<NOWAIT>"]) {
    assertProblem([`nnoremap ${argument} a j`], `vimrc line 1: ${argument} isn't supported`);
  }
  assertProblem(["nmap <silent> <expr> a j"], "vimrc line 1: <expr> isn't supported");
});

test("a map without keys to map is refused", () => {
  assertProblem(["nmap"], "vimrc line 1: nmap needs keys to map");
  assertProblem(["nnoremap   "], "vimrc line 1: nnoremap needs keys to map");
  assertProblem(["map <silent>"], "vimrc line 1: map needs keys to map");
  assertProblem(["noremap <Nop> j"], "vimrc line 1: noremap needs keys to map");
  assertProblem(["nmap <nop> j"], "vimrc line 1: nmap needs keys to map");
});

test("a map without a right-hand side is refused", () => {
  assertProblem(["nmap a"], "vimrc line 1: nmap needs a right-hand side");
  assertProblem(["nnoremap <silent> a   "], "vimrc line 1: nnoremap needs a right-hand side");
});

test("unmapping keys that aren't mapped names them as written", () => {
  assertProblem(["nmap a j", "unmap b"], "vimrc line 2: no mapping for b");
  assertProblem(["nunmap <Leader>x"], "vimrc line 1: no mapping for <Leader>x");
  assertProblem(["nmap a j", "unmap a", "unmap a"], "vimrc line 3: no mapping for a");
  assertProblem(["nmap a j", "unmap a j"], "vimrc line 2: no mapping for a j");
});

test("the plugin's own keys aren't maps and can't be unmapped", () => {
  assertProblem(["unmap j"], "vimrc line 1: no mapping for j");
});

test("unmap without keys is refused", () => {
  assertProblem(["unmap"], "vimrc line 1: unmap needs keys to unmap");
  assertProblem(["nunmap  "], "vimrc line 1: nunmap needs keys to unmap");
});

test("mapclear with arguments is refused", () => {
  assertProblem(["mapclear <buffer>"], "vimrc line 1: mapclear takes no arguments");
  assertProblem(["nmapclear a"], "vimrc line 1: nmapclear takes no arguments");
});

test("a mapleader of more or less than one key is refused", () => {
  assertProblem(['let mapleader = ",,"'], "vimrc line 1: mapleader must be one key");
  assertProblem(['let mapleader = ""'], "vimrc line 1: mapleader must be one key");
  assertProblem(["let mapleader = ''"], "vimrc line 1: mapleader must be one key");
  assertProblem(['let mapleader = "<Space>"'], "vimrc line 1: mapleader must be one key");
});

test("let of another variable is refused, naming it", () => {
  assertProblem(['let g:foo = "x"'], "vimrc line 1: let g:foo isn't supported");
  assertProblem(["let maplocalleader = ','"], "vimrc line 1: let maplocalleader isn't supported");
  assertProblem(["let Mapleader = ','"], "vimrc line 1: let Mapleader isn't supported");
});

test("let mapleader without a quoted string is refused", () => {
  const problem = 'vimrc line 1: let needs a quoted string, such as let mapleader = ","';
  for (const line of [
    "let",
    "let = ','",
    "let mapleader",
    "let mapleader ','",
    "let mapleader = ,",
    'let mapleader = ","x',
    'let mapleader = ","  " a comment',
    'let mapleader = ",',
    "let mapleader = ','x",
    "let mapleader = '''",
    'let mapleader = "\\t"',
    'let mapleader = "\\<Foo>"',
    'let mapleader = "\\<Space"',
    'let mapleader = "\\"',
  ]) {
    assertProblem([line], problem);
  }
});

test("set timeoutlen without a whole number of milliseconds is refused", () => {
  const problem = "vimrc line 1: timeoutlen must be a whole number of milliseconds";
  for (const line of ["set timeoutlen", "set tm=", "set tm=abc", "set tm=1.5", "set tm=-1", "set tm = 500", "set timeoutlen=500 hlsearch"]) {
    assertProblem([line], problem);
  }
});

test("set of another option is refused, naming it as written", () => {
  assertProblem(["set hlsearch"], "vimrc line 1: set hlsearch isn't supported");
  assertProblem(["set   ttimeoutlen=50  "], "vimrc line 1: set ttimeoutlen=50 isn't supported");
  assertProblem(["set TM=50"], "vimrc line 1: set TM=50 isn't supported");
  assertProblem(["set"], "vimrc line 1: set isn't supported");
});

test("only the first bad line is reported", () => {
  assertProblem(["nmap a j", "nmap b", "foo"], "vimrc line 2: nmap needs a right-hand side");
});

test("key notation reads characters as themselves and a space as <Space>", () => {
  assert.deepEqual(parseKeys("aZ:}0", "\\"), ["a", "Z", ":", "}", "0"]);
  assert.deepEqual(parseKeys("a b", "\\"), ["a", "<Space>", "b"]);
  assert.deepEqual(parseKeys("é😀", "\\"), ["é", "😀"]);
});

test("key notation reads known names in any case, in their canonical spelling", () => {
  const cases = {
    "<cr><CR><Enter><return>": ["<CR>", "<CR>", "<CR>", "<CR>"],
    "<esc><Tab><bs><DEL>": ["<Esc>", "<Tab>", "<BS>", "<Del>"],
    "<up><Down><LEFT><right>": ["<Up>", "<Down>", "<Left>", "<Right>"],
    "<home><End><pageup><PageDown>": ["<Home>", "<End>", "<PageUp>", "<PageDown>"],
    "<f1><F12>": ["<F1>", "<F12>"],
    "<space><Bar><bslash><LT>": ["<Space>", "|", "\\", "<"],
    "<c-d><C-D><c-]>": ["<C-d>", "<C-d>", "<C-]>"],
    "<s-tab><S-ENTER><s-f5><s-space><S-SPACE>": ["<S-Tab>", "<S-CR>", "<S-F5>", "<S-Space>", "<S-Space>"],
  };
  for (const [text, keys] of Object.entries(cases)) {
    assert.deepEqual(parseKeys(text, "\\"), keys, text);
  }
});

test("<Leader> in key notation stands for the leader given", () => {
  assert.deepEqual(parseKeys("<Leader>a<leader>", ","), [",", "a", ","]);
  assert.deepEqual(parseKeys("<leader>", "<Space>"), ["<Space>"]);
});

test("a < that doesn't start a known name is a key of its own, and reading goes on after it", () => {
  assert.deepEqual(parseKeys("<", "\\"), ["<"]);
  assert.deepEqual(parseKeys("a<b", "\\"), ["a", "<", "b"]);
  assert.deepEqual(parseKeys("<foo>", "\\"), ["<", "f", "o", "o", ">"]);
  assert.deepEqual(parseKeys("<<lt>>", "\\"), ["<", "<", ">"]);
  assert.deepEqual(parseKeys("<<CR>", "\\"), ["<", "<CR>"]);
  assert.deepEqual(parseKeys("<C-ab>", "\\"), ["<", "C", "-", "a", "b", ">"]);
  assert.deepEqual(parseKeys("<S-j>", "\\"), ["<", "S", "-", "j", ">"]);
  assert.deepEqual(parseKeys("<M-x>", "\\"), ["<", "M", "-", "x", ">"]);
  assert.deepEqual(parseKeys("<>", "\\"), ["<", ">"]);
});

test("<lt> lets a map's keys hold a literal <", () => {
  assert.deepEqual(mapsOf("nmap <lt>cr> j"), { "< c r >": [{ keys: ["j"] }, false] });
});
