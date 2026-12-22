---
name: attaching-files
description: Use when the user should see or receive a file in Codevisor, such as a screenshot, screen recording, generated image, 3D model, PDF, report, or export, including requests like "change this and send me a video" or "take a screenshot of my desktop".
---

# Attach files

A file reaches the user only when your reply links to it. Creating, saving, or inspecting a file sends nothing.

## Quick reference

| To                                     | Write                                                          |
| -------------------------------------- | -------------------------------------------------------------- |
| Embed an image, video, or PDF          | `![Screenshot](./output/screenshot.png)` on its own line       |
| Embed a 3D model                       | `![Camera](./output/camera.glb)` on its own line               |
| Mention a file in passing              | `You can see the bug in [index.tsx](./src/index.tsx) where...` |
| Link a path with spaces or parentheses | `![Screenshot](</tmp/screen shot (1).png>)`                    |

- Embed files you want the user to see, including screenshots, videos, PDFs, and 3D models. Use a plain link when you are referring to a file in passing.
- Codevisor shows a still thumbnail for a 3D embed. The user can open it to rotate, zoom, and pan. Prefer a self-contained GLB when choosing an export format. Each embed saves one file, so neighboring textures, material libraries, and buffers are not included.
- Supported model extensions include `.glb`, `.gltf`, `.obj`, `.stl`, `.ply`, `.fbx`, `.3mf`, `.usd`, `.usda`, `.usdc`, and `.usdz`.
- Link a file that exists on the machine running the session. Relative paths resolve from the session's working directory. Absolute paths also work.

## Common mistakes

- Putting the embed or link inside code formatting. Write it as plain Markdown in your reply.
- Saying "I recorded a demo" with no embed. The user receives nothing until the reply links the file.
- Repeating an image from Codex's built-in image generation. Codevisor already shows it.
- Using a plain link when the user should see an image, video, or model inline.
