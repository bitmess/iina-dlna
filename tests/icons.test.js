const test = require('node:test');
const assert = require('node:assert/strict');
let icons;
try { icons = require('../plugin/ui/icons.js'); } catch (_) {}
class Node {
  constructor(tag, namespace) { this.tagName=tag; this.namespaceURI=namespace; this.attributes={}; this.children=[]; this.parentNode=null; this._text=''; }
  setAttribute(key,value){this.attributes[key]=String(value);}
  getAttribute(key){return this.attributes[key];}
  get firstChild(){return this.children[0]||null;}
  set textContent(value){this._text=String(value);this.children.forEach(node=>{node.parentNode=null;});this.children=[];}
  get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  appendChild(node){this.insertBefore(node,null);return node;}
  insertBefore(node,before){const index=before?this.children.indexOf(before):this.children.length;this.children.splice(index,0,node);node.parentNode=this;return node;}
  removeChild(node){this.children.splice(this.children.indexOf(node),1);node.parentNode=null;}
}
const document={createElementNS:(namespace,tag)=>new Node(tag,namespace)};

test('all icon names produce actual local SVG geometry without image requests or CSS masks',()=>{
  assert.ok(icons,'inline SVG icon module is available');
  for(const name of icons.names){
    const svg=icons.create(document,name);
    assert.equal(svg.tagName,'svg');assert.equal(svg.namespaceURI,'http://www.w3.org/2000/svg');
    assert.equal(svg.getAttribute('aria-hidden'),'true');
    assert.equal(svg.getAttribute('viewBox'),'0 0 24 24');
    assert.ok(svg.children.length>0,name);
    assert.equal(svg.children.some(node=>['image','use','script'].includes(node.tagName)),false,name);
  }
});

test('translating or changing a button label restores one SVG and preserves its text and click handler',()=>{
  assert.ok(icons,'inline SVG icon module is available');
  const button=new Node('button');button.textContent='Discover Servers';button.setAttribute('data-icon','discover');
  const click=()=>{};button.onclick=click;
  icons.decorateElement(document,button);icons.decorateElement(document,button);
  assert.equal(button.children.length,1);assert.equal(button.textContent,'Discover Servers');
  button.textContent='重新发现';
  icons.decorateElement(document,button);
  assert.equal(button.children.length,1);assert.equal(button.textContent,'重新发现');assert.equal(button.onclick,click);
  assert.equal(button.firstChild.tagName,'svg');
});
