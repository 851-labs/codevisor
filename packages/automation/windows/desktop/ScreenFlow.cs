using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Threading;

sealed class ScreenFlow
{
    const int FrameInterval = 16;
    const int MaxFrames = 6;
    const int MinBytes = 16 * 1024;
    const int MaxBytes = 256 * 1024;
    const int FeedbackTimeout = 5000;

    struct SentFrame
    {
        public long Sequence, Sent;
        public int Bytes;
    }

    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly Queue<SentFrame> pending = new Queue<SentFrame>();
    long input, changed, priorChange, started, sequence;
    long probe = -1, baseline = Int64.MaxValue, adjusting, lastAck;
    int outstanding, budget = MaxBytes / 2;
    double roundTrip = 50;

    public Rectangle? Area { get; private set; }

    public void Enable(Rectangle? area)
    {
        Area = area;
        if (area.HasValue) return;
        pending.Clear();
        outstanding = 0;
    }

    public void Input() { Interlocked.Exchange(ref input, clock.ElapsedMilliseconds); }
    public void Begin() { started = clock.ElapsedMilliseconds; }
    public void Changed()
    {
        var now = clock.ElapsedMilliseconds;
        if (now - priorChange < 300) changed = now;
        priorChange = now;
    }

    public void Probe() { probe = clock.ElapsedMilliseconds; }

    int Slots { get { return Math.Min(MaxFrames, 1 + (int)Math.Ceiling(roundTrip / FrameInterval)); } }
    bool Full { get { return pending.Count >= Slots || outstanding >= budget; } }
    int TimeoutLeft
    {
        get { return FeedbackTimeout - (int)(clock.ElapsedMilliseconds - pending.Peek().Sent); }
    }

    public bool TimedOut { get { return pending.Count > 0 && TimeoutLeft <= 0; } }

    public int Delay(bool streaming)
    {
        if (streaming && Full) return Math.Max(0, TimeoutLeft);
        var now = clock.ElapsedMilliseconds;
        var idle = now - Math.Max(changed, Interlocked.Read(ref input));
        int interval = FrameInterval;
        if (idle > 2000) interval = 125;
        else if (idle > 300) interval = 50;
        return (int)Math.Max(0, started + interval - now);
    }

    public int QualityLimit
    {
        get
        {
            if (budget <= 32 * 1024) return 50;
            if (budget <= 64 * 1024 || outstanding > budget / 2) return 64;
            if (outstanding > budget / 4 || roundTrip > 180) return 76;
            return 100;
        }
    }

    public byte[] Sent(int bytes)
    {
        var frame = new SentFrame { Sequence = ++sequence, Sent = clock.ElapsedMilliseconds, Bytes = bytes };
        pending.Enqueue(frame);
        outstanding += bytes;
        return BitConverter.GetBytes(frame.Sequence);
    }

    public void Acknowledge(byte[] payload)
    {
        if (payload.Length == 0 && probe >= 0)
        {
            baseline = clock.ElapsedMilliseconds - probe;
            roundTrip = baseline;
            probe = -1;
            return;
        }
        if (pending.Count == 0 || payload.Length != sizeof(long)) return;
        long acknowledged = BitConverter.ToInt64(payload, 0);
        if (acknowledged < pending.Peek().Sequence || acknowledged > sequence) return;
        SentFrame frame;
        do
        {
            frame = pending.Dequeue();
            outstanding -= frame.Bytes;
        } while (frame.Sequence < acknowledged);
        var now = clock.ElapsedMilliseconds;
        var elapsed = now - frame.Sent;
        long spacing = now - lastAck;
        lastAck = now;
        baseline = Math.Min(baseline, elapsed);
        roundTrip += 0.25 * (elapsed - roundTrip);
        if (frame.Sequence <= adjusting || frame.Bytes < 4096) return;

        long excess = elapsed - baseline;
        long delivery = Math.Max(1, Math.Min(spacing, excess));
        long target = frame.Bytes * Math.Max(32, baseline + FrameInterval) / delivery;
        if (excess > Math.Max(45, baseline / 2) && target < budget)
        {
            budget = Math.Max(MinBytes, Math.Max(budget / 2, (int)target));
            adjusting = sequence;
        }
        else if (excess < 24 || (target > budget && spacing >= 8))
            budget = Math.Min(MaxBytes, budget + Math.Max(4096, budget / 8));
    }
}
