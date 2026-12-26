"""Exercise the real Fast Agent Studio RPC process and verify chat attachments.

Run from an isolated Linux directory. With --messages, both models are real.
Otherwise the local Messages fixture chooses the tools deterministically. The
engine always comes from the specified FastPlugin configuration. --world uses
real Messages calls and checks sequential world actions in one turn.
"""
import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import threading
import time

TASKS = [
    '帮我画一张 1024x1024 的图片，seed 为 7823。画面是一把竹柄青色陶瓷茶壶，放在胡桃木桌上，清晨柔和的阳光。用聊天附件交付即可，不要写项目文件。',
    '编辑刚才这张图，只把茶壶颜色改为橙色，保留竹柄、桌子和背景。尺寸 1024x1024，seed 为 7824。仍然只要聊天附件。'
]

class Messages(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        v = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        tool = ('image_generate', 'image_edit')[self.server.turn]
        assert tool in [t['name'] for t in v['tools']]
        self.server.calls += 1
        if self.server.calls == 1:
            params = dict(size='1024x1024', seed=7823+self.server.turn, prompt=(
                'A teal ceramic teapot with a bamboo handle on a walnut table, soft morning sunlight.',
                'Change the teapot to orange ceramic, keep the handle and table unchanged.')[self.server.turn])
            if self.server.turn:
                params['image_id'] = self.server.image_id
            content = dict(type='tool_use', id='call_01', name=tool, input=params)
            stop = 'tool_use'
        else:
            assert self.server.calls < 5 and 'base64' not in str(v)
            content = dict(type='text', text='附件已返回。')
            stop = 'end_turn'
        data = json.dumps(dict(id='msg_1', type='message', role='assistant', stop_reason=stop,
                               usage=dict(input_tokens=160, output_tokens=64), content=[content])).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

def main():
    parser = argparse.ArgumentParser()
    for k in ['studio', 'box', 'node', 'config', 'out']:
        parser.add_argument('--'+k, type=Path, required=True)
    parser.add_argument('--messages')
    parser.add_argument('--world', action='store_true')
    parser.add_argument('--model', default='qwen4')
    args = parser.parse_args()
    if args.world and not args.messages:
        parser.error('--world requires a Messages endpoint')
    tasks = TASKS if not args.world else [
        '用世界模型创建一个第一人称漫游场景，清晨薄雾中的松林小径，远处有清澈的湖泊。'
        '创建后先前进一步，再向右转头，共三个连续片段。请在这一轮依次调用 world_create、'
        'world_move(forward)、world_move(look_right)，使用同一个 world_id，直接交付三个聊天附件。'
    ]
    root = args.out.resolve()
    root.mkdir(mode=0o700, parents=True)
    for d in ['bin', 'settings', 'work']:
        (root/d).mkdir()
    sandbox = root/'bin'/'studio-box.sh'
    sandbox.write_text(args.box.read_text())
    sandbox.chmod(0o700)
    messages = args.messages
    if not messages:
        server = ThreadingHTTPServer(('127.0.0.1', 0), Messages)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        messages = 'http://127.0.0.1:'+str(server.server_port)
    (root/'settings'/'defaults.json').write_text(json.dumps(dict(base=messages, name=args.model)))
    env = dict(PATH='/usr/bin:/bin', HOME=str(root), LANG='C.UTF-8',
               FASTPLUGIN_CLI=str(Path(__file__).resolve().parents[1]/'cli.mjs'),
               FASTPLUGIN_NODE=str(args.node.resolve()), FASTPLUGIN_CONFIG=str(args.config.resolve()))
    with subprocess.Popen([str(args.studio.resolve()), '--rpc'], cwd=root, env=env, text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        seq = 0
        def rpc(method, **params):
            nonlocal seq
            seq += 1
            proc.stdin.write(json.dumps(dict(id=seq, method=method, params=params))+'\n')
            proc.stdin.flush()
            for line in proc.stdout:
                v = json.loads(line)
                if v.get('id') == seq:
                    if 'error' in v:
                        raise RuntimeError(v['error'])
                    return v['result']
            raise RuntimeError('worker stopped')
        try:
            rpc('web_mode', text='off')
            for i, task in enumerate(tasks):
                if not args.messages:
                    server.turn, server.calls = i, 0
                previous = len(rpc('state')['thread']['items'])
                started = time.monotonic()
                rpc('send', text=task)
                while (state := rpc('state'))['busy']:
                    if time.monotonic()-started > 1800:
                        raise TimeoutError()
                    time.sleep(.35)
                rows = state['thread']['items'][previous:]
                for item in rows:
                    print(item.get('kind'), item.get('name', ''), item.get('ok', ''),
                          str(item.get('preview') or item.get('text') or '')[:200], flush=True)
                if args.world:
                    clips = [x for x in rows if x.get('download')]
                    assert [x['name'] for x in clips] == ['world_create', 'world_move', 'world_move']
                    for item in clips:
                        meta = item['download']
                        assert meta['frames'] == 20 and meta['fps'] == 24 and meta['mime'] == 'video/mp4'
                        content = rpc('download', source=meta['run'], leaf=meta['leaf'])
                        data = base64.b64decode(content['data'], validate=True)
                        assert data[4:8] == b'ftyp' and meta['sha256'] == hashlib.sha256(data).hexdigest()
                    assert not list((root/'work').rglob('*.mp4'))
                    continue
                action = ('image_generate','image_edit')[i]
                files = [x['download'] for x in rows if x.get('name') == action and x.get('download')]
                assert len(files) == 1, 'Expected one PNG from '+action
                meta = files[0]
                content = rpc('download', source=meta['run'], leaf=meta['leaf'])
                png = base64.b64decode(content['data'], validate=True)
                assert png.startswith(b'\x89PNG\r\n\x1a\n') and meta['sha256'] == hashlib.sha256(png).hexdigest()
                assert not list((root/'work').rglob('*.png'))
                if not args.messages:
                    server.image_id = meta['image_id']
                print(action, round(time.monotonic()-started, 3), meta['sha256'], meta['run'], meta['leaf'], flush=True)
            rpc('new')
            try:
                rpc('download', source=meta['run'], leaf=meta['leaf'])
            except RuntimeError as err:
                assert '附件' in str(err)
            else:
                raise AssertionError('Attachment escaped its conversation')
            print('PASS', flush=True)
        finally:
            proc.stdin.close()
            if not args.messages:
                server.shutdown()

if __name__ == '__main__':
    main()
