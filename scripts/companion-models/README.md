# 桌面伴侣模型与动作制作

奶龙的可编辑 GLB、原始参考图、骨骼、动作和图集生成脚本都在这里。可直接把 [nailong.glb](nailong/nailong.glb) 导入 Blender 或其他支持动画 glTF 的软件。码舱 Windows 客户端播放预先生成的透明图集。

## 找到要改的地方

| 内容 | 项目文件 |
| --- | --- |
| 站姿、托腮、坐睡的三张参考图 | [nailong/references](nailong/references/) |
| 站姿轮廓、头身衔接、眼皮和面部贴图 | [reconstruct.py](nailong/reconstruct.py) |
| 骨架、表情、固定相机、GLB 动画导出 | [rig.mjs](nailong/rig.mjs) |
| 肩、肘、前爪和指尖的造型及运动 | [forelimbs.mjs](nailong/forelimbs.mjs) |
| 各个动作的身体重心、手掌落点和节奏 | [actions.mjs](nailong/actions.mjs) |
| 与人物交互的笔记本、笔、终端、夹板和桌子 | [props.mjs](nailong/props.mjs) |
| 歪头坐睡的闭合网格、呼吸和轻点头 | [seated.py](nailong/seated.py) |
| 两只脚的趾形、脚掌外沿和手身轮廓的颜色 | [seated_feet.py](nailong/seated_feet.py) 与 [skin_edge.py](nailong/skin_edge.py) |
| Windows 实际播放的顺序、关键帧时长、减少动画时显示的帧 | [clips.json](../../desktop/Companion/clips.json) |

同一骨架控制奶龙的头、颈、躯干和四肢。前爪从肩膀连到收尖的掌端，三枚爪尖固定在掌端，掌垫贴在前爪表面。调整手势时，一起指定指尖的朝向、掌心的朝向和肘部经过的位置。托腮的爪尖落在两颊，招手由单侧前臂带动。写字、按键和扶夹板的落点取自各自的道具。头和颈分担同一个转角。坐睡另有一份由坐姿参考校准的身体形状，入睡后用肚子的呼吸带动动作，双脚保持着地。参考图主要覆盖正面和正面偏侧的固定视角，模型背部的形状和皮肤颜色由这些参考推定。

抬爪时，弯曲从肩部延续到掌心中段。转角较大时，骨架会保持肘外侧的轮廓，压缩内侧，避免内侧表面折叠。调整挥爪的肘部时，可对照站姿参考图右侧前肢的内、外两条弧线，再检查抬起一半和落到一半的姿势。导出程序会回读 GLB，对照弯处的皮肤顶点和掌骨的位置。

## 重建动作

从仓库根目录运行。制作用到 Python、Node.js 和本机 Chrome。可以将 `PYTHON` 或 `CHROMIUM_PATH` 指向要使用的解释器或 Chromium 可执行文件。这些依赖只用于离线制作。

```powershell
python -m pip install -r scripts/companion-models/requirements.txt
npm ci --prefix scripts/companion-models --ignore-scripts
npm --prefix scripts/companion-models run build:nailong -- --inspect
```

`--inspect` 在项目的 `.tmp/companion-models/` 下新建本次渲染目录，每个状态输出两张姿态图。静止状态输出一张。打开目录中的 `tiles` 可以先看手、道具、身体轮廓和脚底位置。

```powershell
npm --prefix scripts/companion-models run build:nailong -- --previews
```

完整制作会从参考图重建网格，按 [动作表](../../desktop/Companion/clips.json) 采样，导出并回读 GLB，生成透明图集与双向运动数据。结果写入 [模型](nailong/nailong.glb)、[桌面图集](../../desktop/Companion/Art/) 和 [外观设置预览](../../public/ui/companions/nailong.webp)。`--previews` 还会在当次临时目录下输出每个动作的 30 帧每秒序列和透明 WebP。仅更新正式资源时可省略这个参数。

## 从模型到桌面

- 十二种运行状态共用十三段桌面动作。待机、工作、思考、执行命令、协作、提问、审批、低额度、庆祝、坐睡和断开连接各有一段，单击招呼时会随机播放「托腮卖萌」或「挥爪招手」。触发条件见 [CompanionState.cs](../../desktop/Companion/CompanionState.cs) 和 [CompanionWindow.xaml.cs](../../desktop/Companion/CompanionWindow.xaml.cs)。
- 图集按四列保存。各动作使用固定相机和脚底基线。修改关键帧间隔后，[打包脚本](pack-actions.py) 会一起重算相邻姿势之间和循环末尾的运动数据。
- 调整手持物时，先放好桌面或夹板，再从物件本身的三维坐标定位笔尖、按键或托住下沿的手掌。在浅色和深色底上放大看手爪、下巴和脚趾，再缩到实际桌面大小检查。完成一个循环后，还要检查回到第一帧的衔接和「减少动画」显示的姿势。
- 写字和执行命令共用一张木桌。桌板、四条桌腿、摊开的书和终端底座使用同一个坐标系，俯视角作用在整张桌子上。纸页有弧度，笔尖和压住纸页的前爪按各自落点读取纸面高度。

## 水豚噜噜

噜噜当前使用 [桌面二维图集](../../desktop/Companion/Art/) 和自己的播放时长，已有待机、任务动作及趴在沙发上睡觉的状态。用户提供的三份原始 ZIP 已完整保存在本机项目的 `artifacts/companion-study/lulu-inputs/`。这些本地参考未进入桌面安装包。

| 原始参考 | 压缩包目录中列出的模型 |
| --- | --- |
| 噜噜_加油挥手.zip | 一个 STL |
| 水豚噜噜4色_stls.zip | 一个 STL |
| 水豚噜噜双手插兜_stls.zip | 十一个分件 STL |

目前已清点的是静态网格文件。噜噜的可动画骨架、材质和三维动作尚待制作。
