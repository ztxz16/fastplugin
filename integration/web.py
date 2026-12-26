"""Run in the studio directory of an unused private kit with a real Messages service.

This exercises the WebUI's Unix-socket API without a browser. Invoke through
start.sh so that the host provides the same plugin environment as production.
"""
import argparse
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import time

from studio import TASKS


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=18746)
    ap.add_argument('--hub', action='store_true', help='Use the Studio end of the Hub protocol with FASTAGENT_HUB_*')
    modes = ap.add_mutually_exclusive_group()
    modes.add_argument('--video', action='store_true', help='Generate a picture, animate that exact attachment and request a second clip from text')
    modes.add_argument('--video-only', action='store_true', help='Generate one portrait video without the image engine')
    ap.add_argument('--size', type=int, choices=[1024, 2048], default=1024)
    args = ap.parse_args()
    assert 1024 <= args.port < 65536
    assert os.environ.get('FASTPLUGIN_CONFIG')
    assert not Path('sessions').exists(), 'Use an unpacked kit without existing conversations'
    host = f'127.0.0.1:{0 if args.hub else args.port}'
    addr = 'runs/hub/http.sock' if args.hub else f'/dev/shm/naiveagent-web-{args.port}/http.sock'
    assert not os.path.lexists(addr), 'Choose a fresh port'

    def request(path, body=None, authorized=True):
        conn = http.client.HTTPConnection(host)
        sock = socket.socket(socket.AF_UNIX)
        sock.settimeout(20)
        conn.sock = sock
        try:
            sock.connect(addr)
            headers = {'Content-Type': 'application/json', 'Origin': 'http://'+host}
            if authorized:
                headers['X-Fast-Agent-UI'] = '1'
            conn.request('GET' if body is None else 'POST', path, body, headers)
            response = conn.getresponse()
            assert response.status == (200 if authorized else 403), response.status
            return response.read()
        finally:
            conn.close()

    state = {}
    def call(method, **params):
        envelope = dict(method=method, project='work', thread=state.get('thread', {}).get('id'),
                        run=state.get('run'), params=params)
        data = json.loads(request('/api/call', json.dumps(envelope)))
        if 'error' in data:
            raise ValueError(data['error'])
        return data['result']

    proc = subprocess.Popen(['./bin/studio', *(['--hub'] if args.hub else ['--web', str(args.port)])])
    try:
        for _ in range(100):
            if os.path.exists(addr):
                break
            assert proc.poll() is None
            time.sleep(.1)
        request('/api/call', '{}', False)
        assert b'Fast Agent Studio' in request('/healthz')
        assert '预览图片' in request('/app.js').decode()
        state = call('snapshot')
        tasks = TASKS
        if args.video_only:
            assert '播放视频' in request('/app.js').decode()
            tasks = ['请直接生成一段竖屏视频。微距镜头，雨后一颗透明的水滴沿着翠绿色的叶子缓慢滑动，背景是虚化的树林，只有雨声和鸟鸣。480x832、124 帧、seed 7823。用聊天附件返回。']
        elif args.video:
            assert '播放视频' in request('/app.js').decode()
            tasks = [TASKS[0],
                     '请用刚才生成的青色茶壶图片作为第一帧，让镜头缓慢推进，壶嘴上方有轻柔的水汽飘动，保留竹柄、桌面和背景。只保留室内环境声。生成 832x480、124 帧、seed 7824 的视频，作为聊天附件返回。',
                     '再单独用文字生成一段视频，不引用之前的图。黄色折纸帆船在晨光下的森林池塘缓慢漂动，水面泛起涟漪，只有水声和鸟鸣。832x480、124 帧、seed 7825，只要聊天附件。']
        for i, text in enumerate(tasks):
            text = text.replace('1024', str(args.size))
            start = time.monotonic()
            call('send' if i else 'begin', text=text, model_revision=state['connection']['revision'],
                 effort='low', web_mode='off', permission='review')
            progress = []
            while True:
                state = call('snapshot')
                if not state['busy']:
                    break
                if '%' in state['activity'] and state['activity'] not in progress:
                    progress.append(state['activity'])
                assert time.monotonic()-start < 1800
                time.sleep(.25)
            if args.video_only:
                tool = 'video_generate'
            elif args.video:
                tool = ('image_generate', 'video_animate', 'video_generate')[i]
            else:
                tool = ('image_generate', 'image_edit')[i]
            files = [x['download'] for x in state['thread']['items']
                     if x.get('name') == tool and x.get('download')]
            assert len(files) == 1, tool
            meta = files[0]
            reply = call('download', source=meta['run'], leaf=meta['leaf'])
            raw = base64.b64decode(reply['data'], validate=True)
            assert hashlib.sha256(raw).hexdigest() == meta['sha256']
            assert meta['seed'] == 7823+i
            if tool.startswith('video_'):
                assert (meta['width'],meta['height']) == ((480,832) if args.video_only else (832,480))
                assert (meta['frames'],meta['fps']) == (124,24)
                assert meta['mime']=='video/mp4' and raw[4:8]==b'ftyp'
            else:
                assert meta['width'] == meta['height'] == args.size
            print(tool, len(raw), meta['sha256'], len(progress), 'progress updates',
                  round(time.monotonic()-start,3), 'seconds', flush=True)
        call('new')
        state = call('snapshot')
        try:
            call('download', source=meta['run'], leaf=meta['leaf'])
        except ValueError as err:
            assert '附件' in str(err), str(err)
        else:
            raise AssertionError('Other chat exposed an attachment')
        print('Web API PASS', flush=True)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == '__main__':
    main()
