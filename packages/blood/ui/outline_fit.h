// Moves the edges of a symbol onto whole pixels, so that it is sharp on a screen with one pixel to a point. Portable C.
//
// An outline is a run of commands and their points, as in mac/ui_outlines.h, in pixels with y going down. For each
// axis, outline_moves finds the strokes that run straight across it and picks a place for each: whole pixels for its
// edges, near where they were, with the gaps between strokes kept. outline_moved then moves every point along.
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdlib.h>

typedef struct { double x, y; } OutlinePoint;
typedef struct { double from, to; } OutlineMove;
/// Where the edges go along one axis, from the first to the last. `at` is the caller's to free.
typedef struct { OutlineMove *at; size_t count; } OutlineMoves;
enum { OUTLINE_X, OUTLINE_Y };

#define OUTLINE_STRAIGHT 0.02
#define OUTLINE_SHORTEST_EDGE 0.3
#define OUTLINE_SAME_PLACE 0.12
#define OUTLINE_NEARLY_WHOLE 0.27

/// A straight part of an outline at `place`, that spans `from` to `to` on the other axis. Ink starts or ends there.
typedef struct { double place, from, to; bool starts, taken; } OutlineEdge;
/// A stroke between two edges, or a single edge if both are the same. A longer one weighs more.
typedef struct { double low, high, weight; } OutlineStem;
typedef struct { double low, high; } OutlineChoice;

static double outline_along(OutlinePoint p, int axis) { return axis == OUTLINE_X ? p.x : p.y; }

static bool outline_turns(const OutlinePoint *p, size_t n, size_t i, int axis) {
    return fabs(outline_along(p[i], axis) - outline_along(p[(i + n - 1) % n], axis)) > OUTLINE_STRAIGHT;
}

/// The edges of one closed outline. The handles of a curve that leaves an edge straight on belong to it.
static size_t outline_edges(const OutlinePoint *p, size_t n, int axis, OutlineEdge *out) {
    size_t first = 0, count = 0;
    while (first < n && !outline_turns(p, n, first, axis)) first++;
    if (first == n) return 0;
    for (size_t i = 0; i < n;) {
        const size_t begin = (first + i) % n;
        size_t end = begin;
        for (i++; i < n && !outline_turns(p, n, (first + i) % n, axis); i++) end = (first + i) % n;
        const double start = outline_along(p[begin], !axis), stop = outline_along(p[end], !axis);
        if (fabs(stop - start) < OUTLINE_SHORTEST_EDGE) continue;
        out[count++] = (OutlineEdge){ outline_along(p[begin], axis), fmin(start, stop), fmax(start, stop),
            axis == OUTLINE_X ? stop < start : stop > start, false };
    }
    return count;
}

/// The nearest edge where the ink that starts at `start` ends, up to `widest` away.
static OutlineEdge *outline_across(const OutlineEdge *start, OutlineEdge *edges, size_t count, double widest) {
    OutlineEdge *best = NULL;
    for (OutlineEdge *e = edges; e < edges + count; e++) {
        if (e->starts || e->taken || e->place - start->place > widest) continue;
        if (e->place <= start->place + OUTLINE_STRAIGHT) continue;
        if (e->from >= start->to - OUTLINE_STRAIGHT || e->to <= start->from + OUTLINE_STRAIGHT) continue;
        if (!best || e->place < best->place) best = e;
    }
    return best;
}

static bool outline_near(double a, double b) { return fabs(a - b) < OUTLINE_SAME_PLACE; }

static bool outline_is_part(const OutlineStem *stem, const OutlineStem *whole) {
    const bool low = outline_near(stem->low, whole->low);
    if (stem->low == stem->high) return low || outline_near(stem->low, whole->high);
    return low && outline_near(stem->high, whole->high);
}

/// Adds `stem` to one that lies in the same place, or puts it at the end.
static size_t outline_merge(OutlineStem *all, size_t count, OutlineStem stem) {
    for (size_t i = 0; i < count; i++) {
        if (!outline_is_part(&stem, &all[i])) continue;
        all[i].weight += stem.weight;
        return count;
    }
    all[count] = stem;
    return count + 1;
}

static bool outline_is_wider(const OutlineStem *a, const OutlineStem *b) {
    const double more = (a->high - a->low) - (b->high - b->low);
    return more != 0.0 ? more > 0.0 : a->low < b->low;
}
static bool outline_is_before(const OutlineStem *a, const OutlineStem *b) { return a->low < b->low; }

static void outline_sort(OutlineStem *all, size_t count, bool (*first)(const OutlineStem *, const OutlineStem *)) {
    for (size_t i = 1; i < count; i++) {
        const OutlineStem stem = all[i];
        size_t at = i;
        for (; at > 0 && first(&stem, &all[at - 1]); at--) all[at] = all[at - 1];
        all[at] = stem;
    }
}

/// The strokes along `axis` in order, each once. `out` has room for as many as there are edges.
static size_t outline_stems(OutlineEdge *edges, size_t count, double widest, OutlineStem *out) {
    size_t found = 0;
    for (OutlineEdge *e = edges; e < edges + count; e++) {
        OutlineEdge *end = e->starts ? outline_across(e, edges, count, widest) : NULL;
        if (!end) continue;
        e->taken = end->taken = true;
        out[found++] = (OutlineStem){ e->place, end->place, fmin(e->to - e->from, end->to - end->from) };
    }
    for (OutlineEdge *e = edges; e < edges + count; e++) {
        if (!e->taken) out[found++] = (OutlineStem){ e->place, e->place, (e->to - e->from) / 2.0 };
    }
    outline_sort(out, found, outline_is_wider);
    size_t kept = 0;
    for (size_t i = 0; i < found; i++) kept = outline_merge(out, kept, out[i]);
    outline_sort(out, kept, outline_is_before);
    return kept;
}

/// The places worth trying for `stem`: with its low or its high edge on the pixel before or after it. A width that is
/// all but whole becomes whole.
static int outline_choices(OutlineStem stem, OutlineChoice out[4]) {
    const double low = floor(stem.low), high = floor(stem.high), wide = stem.high - stem.low;
    if (wide == 0.0) {
        out[0] = (OutlineChoice){ low, low };
        out[1] = (OutlineChoice){ low + 1.0, low + 1.0 };
        return 2;
    }
    const double whole = fmax(1.0, floor(wide + 0.5)), width = fabs(wide - whole) < OUTLINE_NEARLY_WHOLE ? whole : wide;
    out[0] = (OutlineChoice){ low, low + width };
    out[1] = (OutlineChoice){ low + 1.0, low + 1.0 + width };
    out[2] = (OutlineChoice){ high - width, high };
    out[3] = (OutlineChoice){ high + 1.0 - width, high + 1.0 };
    return 4;
}

/// What it costs to change the gap between two strokes. One that closes makes a blot.
static double outline_gap_cost(double was, double is) {
    return (is - was) * (is - was) * 1.5 + (was > 0.5 && is < 0.9 ? 6.0 : 0.0);
}

typedef struct { OutlineChoice choices[4]; double cost[4]; int before[4], count; } OutlineStage;

/// The cheapest places for all of them with everything `shift` further, in `out`. Returns what they cost.
static double outline_cheapest(const OutlineStem *stems, size_t count, double shift, OutlineStage *stages, OutlineChoice *out) {
    const double slack = 1e-9;
    for (size_t i = 0; i < count; i++) {
        const OutlineStem stem = { stems[i].low + shift, stems[i].high + shift, stems[i].weight };
        OutlineStage *now = &stages[i], *last = i ? &stages[i - 1] : NULL;
        now->count = outline_choices(stem, now->choices);
        for (int c = 0; c < now->count; c++) {
            const OutlineChoice choice = now->choices[c];
            const double moved = (choice.low + choice.high - stem.low - stem.high) / 2.0;
            double best = last ? INFINITY : 0.0;
            for (int b = 0; last && b < last->count; b++) {
                const double gap = stem.low - stems[i - 1].high - shift;
                const double cost = last->cost[b] + outline_gap_cost(gap, choice.low - last->choices[b].high);
                if (cost >= best - slack) continue;
                best = cost;
                now->before[c] = b;
            }
            now->cost[c] = best + moved * moved * fmin(4.0, 1.0 + stem.weight / 4.0);
        }
    }
    const OutlineStage *end = &stages[count - 1];
    int at = 0;
    for (int c = 1; c < end->count; c++) if (end->cost[c] < end->cost[at] - slack) at = c;
    const double cost = end->cost[at];
    for (size_t i = count; i-- > 0; at = stages[i].before[at]) out[i] = stages[i].choices[at];
    return cost;
}

static void outline_sort_moves(OutlineMove *all, size_t count) {
    for (size_t i = 1; i < count; i++) {
        const OutlineMove move = all[i];
        size_t at = i;
        for (; at > 0 && move.from < all[at - 1].from; at--) all[at] = all[at - 1];
        all[at] = move;
    }
}

/// The places for `count` strokes. All of them may go by `half` a pixel when that suits them better.
static OutlineMoves outline_places(const OutlineStem *stems, size_t count, double half) {
    OutlineMove *moves = calloc(count * 2, sizeof *moves);
    OutlineChoice *here = calloc(count, sizeof *here), *there = calloc(count, sizeof *there);
    OutlineStage *stages = calloc(count, sizeof *stages);
    const double stay = outline_cheapest(stems, count, 0.0, stages, here);
    const double step = outline_cheapest(stems, count, half, stages, there) + 0.15;
    const OutlineChoice *best = step < stay ? there : here;
    for (size_t i = 0; i < count; i++) {
        moves[i * 2] = (OutlineMove){ stems[i].low, best[i].low };
        moves[i * 2 + 1] = (OutlineMove){ stems[i].high, best[i].high };
    }
    free(here);
    free(there);
    free(stages);
    outline_sort_moves(moves, count * 2);
    return (OutlineMoves){ moves, count * 2 };
}

/// Where the edges along `axis` go. What is wider than `widest` is a body and no stroke: its edges move on their own.
static OutlineMoves outline_moves(const char *commands, const OutlinePoint *points, size_t count, int axis, double widest) {
    if (count == 0) return (OutlineMoves){ NULL, 0 };
    OutlineEdge *edges = calloc(count, sizeof *edges);
    OutlineStem *stems = calloc(count, sizeof *stems);
    size_t found = 0, begin = 0, at = 0;
    for (const char *c = commands;; c++) {
        if ((*c == 'M' || *c == 0) && at > begin) {
            found += outline_edges(points + begin, at - begin, axis, edges + found);
            begin = at;
        }
        if (*c == 0) break;
        at += *c == 'C' ? 3 : *c == 'M' || *c == 'L' ? 1 : 0;
    }
    const size_t kept = outline_stems(edges, found, widest, stems);
    // Down rather than up: the letters beside a symbol have more of their ink below their middle.
    const double half = axis == OUTLINE_Y ? 0.5 : -0.5;
    const OutlineMoves moves = kept ? outline_places(stems, kept, half) : (OutlineMoves){ NULL, 0 };
    free(edges);
    free(stems);
    return moves;
}

/// Where `place` goes: with the nearest edge, or in between two.
static double outline_moved(OutlineMoves moves, double place) {
    if (moves.count == 0) return place;
    const OutlineMove first = moves.at[0], last = moves.at[moves.count - 1];
    if (place <= first.from) return place + first.to - first.from;
    if (place >= last.from) return place + last.to - last.from;
    size_t i = 1;
    while (moves.at[i].from < place) i++;
    const OutlineMove a = moves.at[i - 1], b = moves.at[i];
    if (b.from - a.from < 1e-6) return b.to;
    return a.to + (b.to - a.to) * (place - a.from) / (b.from - a.from);
}
