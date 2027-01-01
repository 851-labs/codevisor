// What glass.inc keeps from one frame to the next. Included by renderer.c.

// How often one frame may stop to blur what it has drawn. Glass in a later band shares the last one.
#define GLASS_CUTS   6u
// The same for bands with nothing but lenses, such as the thumbs of tabs.
#define LENS_CUTS    16u
#define GLASS_LEVELS 6u
// How many blurs of one frame can look at what their glass lies over, and how many frames can wait for the answer.
#define LOOK_ROWS    8u
#define LOOK_FRAMES  4u
// The bytes of a row, which are as many as a row of a copy must have at least.
#define LOOK_STRIDE  (GLASS_SEEN * 4u)

// The blurs of the bars, or of the materials: only what is under each, apart from the others.
typedef struct {
    Texture         texture;
    WGPUTextureView level[GLASS_LEVELS]; // of a bar's
    Texture         half;                // the other half of a material's
    uint32_t        n;
    Box             box[FILMS];
    uint64_t        key[FILMS];
} FilmSheet;

// What one stop of the frame blurred last time, and what it was made from.
typedef struct {
    Texture         blur;
    WGPUTextureView level[GLASS_LEVELS];
    uint32_t        levels;
    Texture         near;        // What is under the glass, not blurred, with a texel for each point.
    Texture         sharp;       // What is under the lenses, as it is.
    float           sharp_at[4]; // Points times zw, less xy, is a place in it.
    Sums           *seen;        // What `near` shows of each tile.
    uint32_t        fitting;     // How many levels were made from the `near` of now.
    uint64_t        sharp_key;
    uint64_t        watched;
    FilmSheet       bars, materials;
} GlassCut;

typedef enum { GLASS_UNKNOWN, GLASS_LIGHT, GLASS_DARK } GlassLook;

// The pieces that want to know what they lie over, as the quads have it.
typedef struct {
    uint32_t  n;
    Box       box[GLASS_SEEN];
    uint32_t  slot[GLASS_SEEN];
    GlassLook known[GLASS_SEEN]; // What the app holds for true.
    bool      dark[GLASS_SEEN];  // The look it keeps in the dead band. Nothing known, that is the window's.
    uint32_t  group[GLASS_SEEN]; // Pieces that flow together turn together. 0 is on its own.
} GlassWatches;

typedef struct {
    uint32_t n, w, h;
    float    step;          // How many points a texel has.
    FilmBox  box[FILMS];
    int8_t   of[MAX_GLASS]; // The box of a piece of glass in the list, or -1.
} FilmPlan;

// A place where the frame stops, because the glass [from, to) of the list needs what is drawn so far.
typedef struct {
    GlassCut    *cut;
    uint32_t     from, to;
    Area         fresh;  // Where `near` is drawn again,
    uint32_t     levels; // and how many levels after it.
    uint32_t     behind; // The first level that has to be drawn again everywhere.
    bool         bar, material, sharp, looks;
    FilmPlan     bars, materials;
    GlassWatches watches;
} Stop;

// What one frame measured: nothing, in this frame, on its way back from the GPU, or here to be read.
typedef struct {
    enum { LOOK_FREE, LOOK_MEASURED, LOOK_COMES, LOOK_HERE } state;
    WGPUBuffer   buffer;
    uint32_t     rows;
    GlassWatches watches[LOOK_ROWS];
} GlassLooks;

typedef struct {
    GlassCut   cuts[GLASS_CUTS + LENS_CUTS];
    Stop      *stops;  // MAX_GLASS of them, for the frame that is being drawn.
    // A copy of the window where a piece of glass goes, taken right before it. Most GPUs can't read what they draw on.
    Texture    under;
    Texture    seen; // a row of LOOK_ROWS for each blur, with a pixel for each watched piece
    GlassLooks looks[LOOK_FRAMES];
    uint32_t   look_ix;
    uint32_t   reading; // how many looks are on their way
    GlassLook  turned[GLASS_SEEN]; // for ui_renderer_glass
    uint32_t   idle_frames;
} Glass;
