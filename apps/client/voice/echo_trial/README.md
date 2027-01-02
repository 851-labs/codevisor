# Two apps, one echo

Compares how well two apps take the speakers out of the microphone, with the same two voices and the same room. Both voices are LibriVox recordings in the public domain: Jean-Jacques Rousseau, "Christ and Socrates", and Irvin S. Cobb, "Eating in Berlin", from the [Short Nonfiction Collection 052](https://archive.org/details/nonfiction052_1710_librivox).

It needs Node, ffmpeg, Python with `aiortc`, `aiohttp`, `av` and `numpy`, and two virtual cables. Nothing here goes to OpenAI.

1. `node sounds.mjs build/echo-trial` makes `bot.wav`, `person.wav` and the room.
2. The app's speaker is cable A, or a combined device with cable A in it. Its microphone is cable B. The server of the app asks `http://127.0.0.1:4600` in place of `https://api.openai.com`, and `ws://127.0.0.1:4600` for the events.
3. `node room.mjs --played "CABLE B" --microphone "CABLE B" --echo check --out build/echo-trial/check` sends a click round in a loop and says how long it takes. Go on only when it is below 100 ms. With 171 ms a canceller that works looked as if it did nothing.
4. For each app, once with each of `alone`, `loud` and `quiet`:
   1. `python peer.py build/echo-trial build/echo-trial/APP/loud loud`
   2. `node room.mjs --played "CABLE A" --microphone "CABLE B" --echo loud --out build/echo-trial/APP/loud` runs for 75 seconds.
   3. Start the call two seconds later, so that the room is there from its first word. A room that appears during the call makes every canceller begin to learn in the middle.
   4. End the call, and then `peer.py`.
5. `node measure.mjs build/echo-trial build/echo-trial/APP build/echo-trial/OTHER`

On a Mac `--microphone` is the number of the device, which `ffmpeg -f lavfi -i anullsrc -t 0.1 -f audiotoolbox -list_devices true -` prints.

`room.mjs` takes what the app plays, lets it sound in the room, adds the person from the 15th second on and gives both to the app's microphone. In `loud` the echo is as loud as what was played, in `quiet` 12 dB below. In `alone` the bot says nothing, which shows what the app does to a voice without any echo. `measure.mjs` compares the others with that, so gain control and the codec count for both apps alike. It says how loud the echo really was, how far it went down, and what the person lost while both spoke. Listen to each `sent.wav` too: that is what the bot hears.
