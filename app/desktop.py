# -*- coding: utf-8 -*-
"""桌面版入口：内置 HTTP 服务 + 原生窗口（pywebview / WebView2）。

双击这个文件（或打包后的 exe）就会：
  1. 在本机随机空闲端口起内置服务（复用 app/server_v3.py 的 Handler）
  2. 打开一个原生窗口加载 web4 界面
  3. 关窗口时服务一起退出

开发机运行：python app\\desktop.py
打包：见 docs/桌面版打包.md
"""
from __future__ import annotations

import socket
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'src'))

try:
    from app.version import APP_NAME, __version__ as VERSION
except ImportError:                    # 直接 python app\desktop.py 时
    from version import APP_NAME, __version__ as VERSION      # noqa: F401

START_PORT = 8779


def _free_port(start: int = START_PORT, tries: int = 30) -> int:
    for p in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(('127.0.0.1', p))
                return p
            except OSError:
                continue
    raise RuntimeError(f'{start}~{start + tries - 1} 之间没有空闲端口')


def main():
    import webview                       # noqa: PLC0415
    from http.server import ThreadingHTTPServer  # noqa: PLC0415
    import app.server_v3 as sv           # noqa: PLC0415

    port = _free_port()
    srv = ThreadingHTTPServer(('127.0.0.1', port), sv.Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def pick_path(kind='file'):
        """弹系统对话框，返回所选路径；用户取消返回空串。

        只给「打开 regulation.bin」用：kind='file' 选 bin 文件，kind='folder' 选文件夹。
        浏览器模式（没有 pywebview）前端会自己拦住，不会走到这里。
        """
        try:
            win = webview.windows[0] if webview.windows else None
            if win is None:
                return ''
            if kind == 'folder':
                picked = win.create_file_dialog(webview.FOLDER_DIALOG)
            else:
                picked = win.create_file_dialog(
                    webview.OPEN_DIALOG,
                    file_types=('bin 文件 (*.bin)', '所有文件 (*.*)'),
                )
            if not picked:
                return ''
            if isinstance(picked, (list, tuple)):
                return str(picked[0]) if picked else ''
            return str(picked)
        except Exception as e:           # 对话框没开起来也不能把窗口带崩
            print('pick_path failed:', e)
            return ''

    # 窗口图标必须是真 .ico（pywebview 在 Windows 上把 icon 交给 .NET Icon 解析，
    # 传 png 会抛 System.ArgumentException: 参数“picture”必须是可用作 Icon 的图片）。
    icon = ROOT / 'assets' / 'icon' / 'app.ico'
    win = webview.create_window(
        f'{APP_NAME} v{VERSION}',
        f'http://127.0.0.1:{port}/',
        width=1440, height=900, min_size=(1100, 700),
        confirm_close=True,
    )
    win.expose(pick_path)
    if icon.exists():
        try:
            webview.start(icon=str(icon))
        except Exception:            # 图标坏了也不能挡住启动
            webview.start()
    else:
        webview.start()

    srv.shutdown()
    srv.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
