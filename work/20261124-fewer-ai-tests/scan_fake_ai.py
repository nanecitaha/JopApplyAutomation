"""Lists every test case in the given files, marking with SCRIPT those that give the server a scripted AI reply.
Usage: python3 work/20261124-fewer-ai-tests/scan_fake_ai.py server/test_server.py server/test_repair.py"""
import ast,sys
def scripted_call(node, helpers):
    # returns reason string if this call scripts an AI reply
    f=node.func
    name = f.attr if isinstance(f,ast.Attribute) else (f.id if isinstance(f,ast.Name) else '')
    if name=='fake_client' and (node.args): return 'fake_client(replies)'
    if name=='object' and len(node.args)>=2 and isinstance(node.args[1],ast.Constant) and node.args[1].value in ('call_model','answer_questions','client_factory'):
        # client_factory patched: check what it returns handled via fake_client; call_model with return_value/side_effect
        if node.args[1].value=='client_factory': return None
        if any(k.arg in ('return_value','side_effect') for k in node.keywords) or len(node.args)>2: return 'patch '+node.args[1].value
    return None
for fn in sys.argv[1:]:
    src=open(fn).read(); t=ast.parse(src)
    for c in t.body:
        if not isinstance(c,ast.ClassDef): continue
        helpers={m.name:m for m in c.body if isinstance(m,ast.FunctionDef)}
        def why(fnode, depth=0):
            rs=set()
            for n in ast.walk(fnode):
                if isinstance(n,ast.Call):
                    r=scripted_call(n,helpers)
                    if r: rs.add(r)
                    f=n.func
                    if isinstance(f,ast.Attribute) and isinstance(f.value,ast.Name) and f.value.id=='self' and f.attr in helpers and not f.attr.startswith('test') and depth<3:
                        h=helpers[f.attr]
                        # self.ask(questions, *items): scripted only if items given
                        if f.attr in ('ask',) and len(n.args)<=1 and not n.keywords and not any(isinstance(a,ast.Starred) for a in n.args): continue
                        if f.attr=='ask' and len(n.args)<=1: continue
                        sub=why(h,depth+1)
                        if sub: rs.add('self.'+f.attr+'->'+'/'.join(sorted(sub)))
            return rs
        for n,m in helpers.items():
            if n.startswith('test'):
                r=why(m)
                print(('SCRIPT ' if r else '       ')+fn.split('/')[-1]+'::'+c.name+'.'+n+('   ['+'; '.join(sorted(r))+']' if r else ''))
