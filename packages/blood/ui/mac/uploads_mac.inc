// New glyphs and icons on their way into the atlases. Included by metal_mac.m.
//
// They are drawn there, not copied: for about a second after any blit or compute encoder the driver
// keeps some 130 MB more for the process (measured on an M4 Max), and new glyphs come with nearly
// every scroll.

// Matches UploadUniforms in shaders.metal.inc.
typedef struct {
    uint32_t rect[4];  // in pixels of the atlas
    uint32_t offset;   // of the first byte in the staging buffer, whose rows are packed
} UploadUniforms;

static id<MTLRenderCommandEncoder> upload_pass(id<MTLCommandBuffer> cb, id<MTLTexture> atlas, bool clear) {
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = atlas;
    pass.colorAttachments[0].loadAction = clear ? MTLLoadActionClear : MTLLoadActionLoad;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.colorAttachments[0].clearColor = MTLClearColorMake(0.0, 0.0, 0.0, 0.0);
    return [cb renderCommandEncoderWithDescriptor:pass];
}

static void upload_draw(id<MTLRenderCommandEncoder> enc, id<MTLTexture> atlas, UploadUniforms u) {
    float size[2] = { (float)atlas.width, (float)atlas.height };
    [enc setVertexBytes:&u length:sizeof(u) atIndex:0];
    [enc setVertexBytes:size length:sizeof(size) atIndex:1];
    [enc setFragmentBytes:&u length:sizeof(u) atIndex:0];
    [enc drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
}

// Clears a new or reset glyph atlas and draws this frame's glyphs of its kind into it.
static bool upload_glyphs(UiMetal *m, id<MTLCommandBuffer> cb, uint32_t ri, bool color, id<MTLRenderPipelineState> pso) {
    id<MTLTexture> atlas = color ? m->color_atlas_tex : m->atlas_tex;
    bool clear = color ? m->color_atlas_needs_clear : m->atlas_needs_clear;
    bool any = false;
    for (uint32_t i = 0; i < m->glyph_blit_n && !any; i++) any = m->glyph_blits[i].color == color;
    if (!atlas || (!any && !clear)) return true;
    id<MTLRenderCommandEncoder> enc = upload_pass(cb, atlas, clear);
    if (!enc) return false;
    if (any) {
        [enc setRenderPipelineState:pso];
        [enc setFragmentBuffer:m->glyph_stage[ri] offset:0 atIndex:1];
    }
    for (uint32_t i = 0; i < m->glyph_blit_n; i++) {
        const GlyphBlit *g = &m->glyph_blits[i];
        if (g->color == color) upload_draw(enc, atlas, (UploadUniforms){ { g->x, g->y, g->w, g->h }, g->off });
    }
    [enc endEncoding];
    return true;
}

static bool upload_icons(UiMetal *m, id<MTLCommandBuffer> cb, uint32_t ri, id<MTLRenderPipelineState> pso) {
    id<MTLTexture> atlas = m->icon_atlas_tex;
    if (!atlas) return true;
    if (m->icon_atlas_prev) {
        // An atlas grows once at most, so this copy can stay a blit.
        id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
        if (!blit) return false;
        NSUInteger size = m->icon_atlas_prev.width;
        [blit copyFromTexture:m->icon_atlas_prev sourceSlice:0 sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(size, size, 1)
                    toTexture:atlas destinationSlice:0 destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];
    }
    if (!m->icon_upload_n || !m->icon_stage[ri]) return true;
    id<MTLRenderCommandEncoder> enc = upload_pass(cb, atlas, false);
    if (!enc) return false;
    [enc setRenderPipelineState:pso];
    [enc setFragmentBuffer:m->icon_stage[ri] offset:0 atIndex:1];
    for (uint32_t i = 0; i < m->icon_upload_n; i++) {
        __typeof__(m->icon_uploads[0]) *u = &m->icon_uploads[i];
        upload_draw(enc, atlas, (UploadUniforms){ { u->x, u->y, u->w, u->h }, u->off });
    }
    [enc endEncoding];
    return true;
}

// Everything that this frame's drawing reads from the atlases.
static bool upload_encode(UiMetal *m, id<MTLCommandBuffer> cb, uint32_t ri) {
    bool needed[PIPE_COUNT] = { [PIPE_UPLOAD] = m->icon_upload_n > 0 };
    for (uint32_t i = 0; i < m->glyph_blit_n; i++) needed[m->glyph_blits[i].color ? PIPE_UPLOAD : PIPE_UPLOAD_MASK] = true;
    UiMetalPipelines psos = {0};
    return pipelines_for(m, needed, false, &psos)
        && upload_icons(m, cb, ri, psos.state[PIPE_UPLOAD])
        && upload_glyphs(m, cb, ri, false, psos.state[PIPE_UPLOAD_MASK])
        && upload_glyphs(m, cb, ri, true, psos.state[PIPE_UPLOAD]);
}
