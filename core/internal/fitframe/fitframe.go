// Package fitframe lets a frame with somebody else's HTML tell how high it is, so that the page around
// it can scroll the two together, and that Escape was pressed in it. Nobody can ask a frame of another
// origin, and its keys never reach the page around it.
package fitframe

import (
	"crypto/sha256"
	"encoding/base64"
)

// Watch is a function that posts {height} to the page around the frame, now and at every change. The
// HTML may not tie its height to that of the frame: the two would make each other higher forever. What
// is left of that, such as 100vh, stops after a few times. The first time does not wait for the observer,
// which rests while the frame is out of sight. It also posts {escape:true} for that key, and tells of no
// other key.
const Watch = `addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.repeat&&!e.isComposing)parent.postMessage({escape:true},'*')});` +
	`function fit(){const d=document.documentElement,b=document.body;let n=0,w=0,h=0;` +
	`for(const e of [d,b])for(const p of ['height','min-height','max-height'])e.style.setProperty(p,p==='max-height'?'none':p==='height'?'auto':'0','important');` +
	`const tell=()=>{if(innerWidth===w&&innerHeight!==h){if(++n>5)return}else n=0;w=innerWidth;h=innerHeight;` +
	`parent.postMessage({height:Math.ceil(Math.max(d.offsetHeight,b.scrollHeight))+h-d.clientHeight},'*')};` +
	`tell();new ResizeObserver(tell).observe(d)}`

// Source is what a policy has in script-src to run this one script and no other.
func Source(script string) string {
	sum := sha256.Sum256([]byte(script))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}
