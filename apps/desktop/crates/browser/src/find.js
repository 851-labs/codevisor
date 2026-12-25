Object.freeze(
  (() => {
    function containing(items, offset) {
      let low = 0
      let high = items.length
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2)
        if (items[mid].at <= offset) low = mid
        else high = mid
      }
      return items[low]
    }

    function distance(start, end, low, high) {
      if (start >= low && end <= high) return 0
      if (end - start > high - low) return start - low
      return (start + end - low - high) / 2
    }
    function scrollable(value) {
      return value === "auto" || value === "scroll" || value === "overlay"
    }

    return (query, step) => {
      const key = Symbol.for("codevisor.browser.find")
      const previous = window[key]
      const highlights = window.CSS?.highlights
      const remove = (name) => {
        highlights?.get(name)?.clear()
        highlights?.delete(name)
      }
      const clear = () => {
        previous?.observer?.disconnect()
        remove("cv-find")
        remove("cv-current")
        previous?.style?.remove()
        if (previous?.selection) {
          const selection = getSelection()
          if (selection?.rangeCount && selection.getRangeAt(0) === previous.selection) {
            selection.removeAllRanges()
          }
        }
        delete window[key]
      }
      if (!query || !document.body) {
        clear()
        return [0, 0]
      }

      function collect(anchor) {
        const literal = query.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&").replaceAll(" ", "[ \\u00a0]")
        const pattern = new RegExp(literal, "giu")
        const runs = []
        let text = ""
        let parts = []
        let count = 0
        let anchored = -1
        function flush() {
          if (!text) return
          const starts = []
          for (const hit of text.matchAll(pattern)) starts.push(hit.index)
          if (starts.length) {
            if (anchor) {
              for (let i = 0; i < parts.length; i++) {
                const part = parts[i]
                if (part.node !== anchor.node || part.offset > anchor.offset) continue
                const start = part.at + anchor.offset - part.offset
                if (start >= (parts[i + 1]?.at ?? text.length)) continue
                const index = starts.indexOf(start)
                if (index !== -1) anchored = count + index
              }
            }
            runs.push({ at: count, parts, starts: Uint32Array.from(starts) })
            count += starts.length
          }
          parts = []
          text = ""
        }
        function append(node, preserve) {
          const raw = node.data
          const write = (offset, chunk) => {
            if (!chunk) return
            parts.push({ at: text.length, node, offset })
            text += chunk
          }
          if (preserve) return write(0, raw)
          let offset = 0
          for (const space of raw.matchAll(/[ \n\t\f\r]+/g)) {
            if (space[0] === " " && space.index > 0) continue
            write(offset, raw.slice(offset, space.index))
            if (text && !text.endsWith(" ")) write(space.index, " ")
            offset = space.index + space[0].length
          }
          write(offset, raw.slice(offset))
        }
        const stack = [{ next: document.body }]
        while (stack.length) {
          const frame = stack[stack.length - 1]
          const node = frame.next
          if (!node) {
            if (frame.boundary) flush()
            stack.pop()
            continue
          }
          frame.next = node.nextSibling
          if (frame.collapsed && node.localName !== "summary") continue
          if (node.nodeType === Node.TEXT_NODE) {
            if (frame.visible) append(node, frame.preserve)
            continue
          }
          if (
            node.nodeType !== Node.ELEMENT_NODE ||
            node.matches("script,style,noscript,template,textarea,select")
          ) {
            continue
          }
          const style = getComputedStyle(node)
          if (style.display === "none" || style.contentVisibility === "hidden") continue
          const visible = style.visibility === "visible"
          const boundary =
            !visible ||
            (style.display !== "inline" && style.display !== "contents") ||
            node.matches("br,img,canvas,iframe,video,audio,input")
          if (boundary) flush()
          const preserve = ["pre", "pre-wrap", "break-spaces"].includes(style.whiteSpace)
          const collapsed = node.localName === "details" && !node.open
          stack.push({ next: node.firstChild, boundary, visible, preserve, collapsed })
        }
        flush()
        return { runs, count, anchored }
      }

      function rangeFor(runs, index) {
        const run = containing(runs, index)
        const start = run.starts[index - run.at]
        const end = start + query.length
        const first = containing(run.parts, start)
        const last = containing(run.parts, end - 1)
        const range = document.createRange()
        range.setStart(first.node, first.offset + start - first.at)
        range.setEnd(last.node, last.offset + end - last.at)
        return range
      }

      const same = previous?.query === query && step
      if (!same || previous.dirty) {
        clear()
        const { runs, count, anchored } = collect(same && previous.anchor)
        const state = { query, runs, count, index: 0, dirty: false }
        if (same && count && previous.count) {
          const last = anchored < 0 ? previous.index : anchored
          state.index = (last + step + count) % count
        }
        window[key] = state
        if (count && highlights && window.Highlight) {
          state.style = document.createElement("style")
          state.style.textContent =
            "::highlight(cv-find){background-color:#ffe95e;color:#111}" +
            "::highlight(cv-current){background-color:#ff9632;color:#111}"
          document.documentElement.appendChild(state.style)
        }
        state.observer = new MutationObserver(() => {
          state.dirty = true
        })
        state.observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributeFilter: ["hidden", "style", "class", "open"]
        })
      } else if (previous.count) {
        previous.index = (previous.index + step + previous.count) % previous.count
      }
      const state = window[key]
      if (!state.count) return [0, 0]
      const match = rangeFor(state.runs, state.index)
      state.anchor = { node: match.startContainer, offset: match.startOffset }
      if (highlights && window.Highlight) {
        const batch = 1024
        const start = Math.floor(state.index / batch) * batch
        if (state.painted !== start) {
          remove("cv-find")
          const all = new Highlight()
          const end = Math.min(state.count, start + batch)
          for (let i = start; i < end; i++) all.add(rangeFor(state.runs, i))
          highlights.set("cv-find", all)
          state.painted = start
        }
        remove("cv-current")
        highlights.set("cv-current", new Highlight(match))
      } else {
        const selection = getSelection()
        selection.removeAllRanges()
        selection.addRange(match)
        state.selection = match
      }
      function reveal(scroller, box, horizontal, vertical) {
        const rect = match.getBoundingClientRect()
        const top = vertical ? distance(rect.top, rect.bottom, box.top, box.bottom) : 0
        const left = horizontal ? distance(rect.left, rect.right, box.left, box.right) : 0
        if (top || left) scroller.scrollBy({ top, left, behavior: "instant" })
      }
      const parent = match.startContainer.parentElement
      for (let el = parent; el && el !== document.scrollingElement; el = el.parentElement) {
        const vertical = el.scrollHeight > el.clientHeight
        const horizontal = el.scrollWidth > el.clientWidth
        if (!vertical && !horizontal) continue
        const style = getComputedStyle(el)
        reveal(
          el,
          el.getBoundingClientRect(),
          horizontal && scrollable(style.overflowX),
          vertical && scrollable(style.overflowY)
        )
      }
      reveal(window, { top: 0, bottom: innerHeight, left: 0, right: innerWidth }, true, true)
      return [state.index + 1, state.count]
    }
  })()
)
