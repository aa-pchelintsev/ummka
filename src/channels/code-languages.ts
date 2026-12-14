import oneC from "highlight.js/lib/languages/1c";
import actionscript from "highlight.js/lib/languages/actionscript";
import applescript from "highlight.js/lib/languages/applescript";
import clojure from "highlight.js/lib/languages/clojure";
import coffeescript from "highlight.js/lib/languages/coffeescript";
import d from "highlight.js/lib/languages/d";
import dart from "highlight.js/lib/languages/dart";
import delphi from "highlight.js/lib/languages/delphi";
import django from "highlight.js/lib/languages/django";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import elixir from "highlight.js/lib/languages/elixir";
import erlang from "highlight.js/lib/languages/erlang";
import fortran from "highlight.js/lib/languages/fortran";
import fsharp from "highlight.js/lib/languages/fsharp";
import gcode from "highlight.js/lib/languages/gcode";
import groovy from "highlight.js/lib/languages/groovy";
import handlebars from "highlight.js/lib/languages/handlebars";
import haskell from "highlight.js/lib/languages/haskell";
import haxe from "highlight.js/lib/languages/haxe";
import julia from "highlight.js/lib/languages/julia";
import latex from "highlight.js/lib/languages/latex";
import lisp from "highlight.js/lib/languages/lisp";
import matlab from "highlight.js/lib/languages/matlab";
import ocaml from "highlight.js/lib/languages/ocaml";
import pgsql from "highlight.js/lib/languages/pgsql";
import powershell from "highlight.js/lib/languages/powershell";
import puppet from "highlight.js/lib/languages/puppet";
import scala from "highlight.js/lib/languages/scala";
import scheme from "highlight.js/lib/languages/scheme";
import smalltalk from "highlight.js/lib/languages/smalltalk";
import stylus from "highlight.js/lib/languages/stylus";
import vbscript from "highlight.js/lib/languages/vbscript";
import verilog from "highlight.js/lib/languages/verilog";
import vhdl from "highlight.js/lib/languages/vhdl";
import { common, createLowlight, type LanguageFn } from "lowlight";

// Additional Mattermost grammars outside the common Highlight.js distribution.
function createLanguages() {
  const grammars: Record<string, LanguageFn> = {
    ...common,
    "1c": oneC,
    actionscript,
    applescript,
    clojure,
    coffeescript,
    d,
    dart,
    delphi,
    django,
    dockerfile,
    elixir,
    erlang,
    fortran,
    fsharp,
    gcode,
    groovy,
    handlebars,
    haskell,
    haxe,
    julia,
    latex,
    lisp,
    matlab,
    ocaml,
    pgsql,
    powershell,
    puppet,
    scala,
    scheme,
    smalltalk,
    stylus,
    vbscript,
    verilog,
    vhdl,
  };
  const aliases: Record<string, string | string[]> = {
    "1c": "bsl",
    actionscript: "as3",
    coffeescript: "coffee-script",
    d: "dlang",
    diff: "udiff",
    handlebars: "mustache",
    julia: "jl",
    latex: ["texcode", "latexcode"],
    makefile: ["mf", "gnumake", "bsdmake"],
    matlab: "m",
    objectivec: "objective_c",
    php: ["php3", "php4", "php5", "php6"],
    powershell: "posh",
    r: "s",
    smalltalk: "squeak",
    vbnet: "visualbasic",
    vhdl: "vhd",
  };
  // Lowlight's bulk registration uses Object.hasOwn, absent in Safari 14.
  const languages = createLowlight();
  for (const name of Object.keys(grammars))
    languages.register(name, grammars[name]);
  for (const name of Object.keys(aliases))
    languages.registerAlias(name, aliases[name]);
  return languages;
}

// Markdown files can be 512 KiB. Bound synchronous parsing and token DOM per fence.
const maxHighlightLength = 16 * 1024;
let languages: ReturnType<typeof createLanguages> | undefined;
export function highlightCode(language: string, text: string) {
  if (text.length > maxHighlightLength) return null;
  languages ??= createLanguages();
  // Mattermost groups C and C++ under cpp. Highlight.js has a separate C grammar.
  const name = language.toLowerCase() === "c" ? "cpp" : language;
  return languages.registered(name)
    ? languages.highlight(name, text).children
    : null;
}
