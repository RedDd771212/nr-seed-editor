# -*- coding: utf-8 -*-
"""版本号的唯一来源。

改版本：只改这里，并同步 CHANGELOG.md 的对应小节。
  - 桌面版窗口标题
  - 界面右上角的版本徽标（GET /api3/version）
  - 以后接自动更新时，也以这里的版本号为准
打包时 PyInstaller 会顺着 import 把它收进 exe。
"""

__version__ = '3.4.0'

APP_NAME = 'NR 地图种子编辑器'
