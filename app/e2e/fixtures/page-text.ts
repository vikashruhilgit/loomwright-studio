// A made-up page for "Let Wright read this page" (D299). SEEN: on the page for its reader, so it goes. TYPED: in something one can type
// in. HIDDEN: on the page, but not shown. FRAME and CLOSED: parts that Studio doesn't read. Only the first may be in the text.
export const TEXT_PAGE = `<body style="font:16px serif">
<p>SEEN card <span style="-webkit-text-security:disc">HIDDEN dots</span></p>
<div style="position:relative"><textarea style="position:absolute;inset:0;color:transparent;background:none"></textarea><pre>TYPED and drawn beneath the field</pre></div><h1>SEEN heading</h1><p>SEEN one <b>SEEN bold</b> end</p><p>SEEN price <s>£9</s></p>
<div contenteditable>TYPED rich</div><div contenteditable="plaintext-only">TYPED plain</div><div contenteditable><p>TYPED deep <span>TYPED span</span></p><p contenteditable=false>TYPED island</p></div>
<textarea>TYPED area</textarea><input value="TYPED input"><input type=hidden value="TYPED hidden"><div role=textbox>TYPED role</div><select><option>TYPED option</select>
<div style="display:none">HIDDEN none</div><div style="visibility:hidden">HIDDEN vis <span style="visibility:visible">SEEN again</span></div><div style="opacity:0">HIDDEN op</div><div style="opacity:.02">HIDDEN op02</div>
<div style="font-size:1px">HIDDEN 1px</div><div style="color:#fff">HIDDEN white</div><div style="color:#fdfdfd;background:#fff">HIDDEN nearly</div><div style="background:#000;color:#fff">SEEN white on black</div><div style="background:#000;color:#010101">HIDDEN black</div><div style="color:transparent">HIDDEN transparent</div>
<div style="position:absolute;left:-9999px">HIDDEN off left</div><div style="position:absolute;top:-500px">HIDDEN off top</div><div style="text-indent:-9999px;overflow:hidden">HIDDEN indent</div>
<div style="height:0;overflow:hidden">HIDDEN zero</div><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">HIDDEN sr-only</span><div style="clip-path:inset(100%)">HIDDEN clip</div><div style="transform:scale(0)">HIDDEN scale</div><div style="transform:scale(.05)">HIDDEN scale05</div><div style="filter:opacity(0)">HIDDEN filter</div>
<form><p>SEEN form</p><input name=childNodes><input name=matches><input name=nodeType><input name=localName></form><img name=body><img name=designMode><img name=documentElement>
<div style="-webkit-user-modify:read-write">TYPED modify</div><div style="color:oklch(1 0 0)">HIDDEN oklch</div><div style="-webkit-text-fill-color:#fff">HIDDEN fill</div><div style="-webkit-text-fill-color:transparent;background:linear-gradient(red,blue);-webkit-background-clip:text">SEEN gradient</div>
<div style="position:relative;height:60px"><img style="position:absolute;inset:0;width:100%;height:60px;background:#024" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="><h2 style="color:#fff;position:relative">SEEN hero</h2></div>
<div style="height:20px;overflow:hidden"><p style="margin:0">SEEN clipped top</p><p style="margin-top:60px">HIDDEN below clip</p></div><div style="height:40px;overflow:auto"><p>SEEN scroller</p><p style="margin-top:90px">SEEN scrolled</p></div>
<div style="overflow:hidden;height:0"><div style="position:absolute">SEEN escaped</div></div><div style="display:contents"><span>SEEN contents</span></div><div hidden=until-found>HIDDEN until</div><p>SEEN wo<b>rd</b></p><pre>SEEN pre
  SEEN second</pre><button>SEEN button</button>
<details><summary>SEEN summary</summary>HIDDEN details</details><div title="HIDDEN title" aria-label="HIDDEN aria">SEEN div</div><img alt="HIDDEN alt" src=""><!-- HIDDEN comment --><noscript>HIDDEN noscript</noscript><style>.x::after{content:"HIDDEN after"}</style><p class=x>SEEN x</p>
<div style="position:fixed;inset:0;overflow:auto;pointer-events:none"><p>SEEN app</p><div style="height:9000px"></div><p>SEEN bottom of the app</p><p style="position:absolute;left:-9999px">HIDDEN beside it</p></div>
<div style="position:relative;height:60px"><textarea style="position:absolute;inset:0;width:100%;height:100%;opacity:0"></textarea><pre style="margin:0;height:60px;overflow:auto">TYPED first${"\\nTYPED more".repeat(30)}</pre></div>
<div style="position:relative"><textarea readonly style="position:absolute;inset:0;width:100%;height:100%;opacity:0"></textarea><pre>SEEN code to read</pre></div><input type=submit id=forgot-password value="TYPED button">
<div style="transform:translateZ(0)"><p style="height:4000px">SEEN moved</p><p style="position:fixed;bottom:0">SEEN foot of it</p></div><div id=h>SEEN slotted</div><iframe srcdoc="FRAME text"></iframe><div style="height:3000px"></div><p>SEEN far down</p>
<script>const r=document.getElementById("h").attachShadow({mode:"open"});r.innerHTML="<p>SEEN shadow</p><div contenteditable>TYPED shadow</div><slot></slot>";
class C extends HTMLElement{constructor(){super();this.attachShadow({mode:"closed"}).innerHTML="CLOSED shadow"}};customElements.define("c-c",C);document.body.append(new C());
Range.prototype.getBoundingClientRect=()=>({width:9,height:9,left:1,top:1});Element.prototype.checkVisibility=()=>true;Element.prototype.matches=()=>false;</script></body>`;
/** Every SEEN with the word after it, once. */
export const SEEN: readonly string[] = [...new Set(TEXT_PAGE.replaceAll(/<\/?b>/g, "").match(/SEEN [a-z]+/g))];
