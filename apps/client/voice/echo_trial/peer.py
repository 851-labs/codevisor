import asyncio, fractions, json, pathlib, sys, time, uuid, wave
import numpy as np
from aiohttp import web
from aiortc import MediaStreamTrack, RTCPeerConnection, RTCSessionDescription
from av import AudioFrame, AudioResampler

SOUNDS, OUT, ECHO = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3]
RATE, FRAME = 48000, 960
calls = {}


class Bot(MediaStreamTrack):
    kind = "audio"

    def __init__(self):
        super().__init__()
        with wave.open(str(SOUNDS / "bot.wav")) as f:
            self.words = np.frombuffer(f.readframes(f.getnframes()), np.int16)
        if ECHO == "alone":
            self.words = np.zeros_like(self.words)
        self.n, self.begin = 0, None

    async def recv(self):
        self.begin = self.begin or time.time()
        await asyncio.sleep(max(0, self.begin + self.n / RATE - time.time()))
        now = self.words.take(range(self.n, self.n + FRAME), mode="wrap")
        frame = AudioFrame.from_ndarray(now.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate, frame.pts, frame.time_base = RATE, self.n, fractions.Fraction(1, RATE)
        self.n += FRAME
        return frame


async def keep(track):
    OUT.mkdir(parents=True, exist_ok=True)
    mono = AudioResampler(format="s16", layout="mono", rate=RATE)
    with wave.open(str(OUT / "sent.wav"), "wb") as f:
        f.setnchannels(1), f.setsampwidth(2), f.setframerate(RATE)
        try:
            while True:
                for frame in mono.resample(await track.recv()):
                    f.writeframes(frame.to_ndarray().tobytes())
        except Exception as end:
            print("the app's sound ended:", type(end).__name__, flush=True)


async def start(request):
    offer = (await request.json())["transport"]["sdp"]
    call, name = RTCPeerConnection(), "live_" + uuid.uuid4().hex[:6]
    calls[name] = call
    call.addTrack(Bot())
    call.on("track", lambda track: asyncio.ensure_future(keep(track)))
    await call.setRemoteDescription(RTCSessionDescription(offer, "offer"))
    await call.setLocalDescription(await call.createAnswer())
    return web.json_response({"session": {"id": name}, "transport": {"sdp": call.localDescription.sdp}})


async def attach(request):
    line = web.WebSocketResponse()
    await line.prepare(request)
    async for message in line:
        if json.loads(message.data).get("type") == "session.close":
            await line.send_json({"type": "session.closed", "reason": "close_requested"})
            await calls[request.match_info["name"]].close()
    return line


app = web.Application()
app.add_routes([web.post("/v1/live/sessions", start), web.get("/v1/live/sessions/{name}/attach", attach)])
web.run_app(app, host="127.0.0.1", port=4600)
