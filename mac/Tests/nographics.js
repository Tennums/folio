// The Macs of GitHub have no graphics chip that WebKit can use. There the test goes through everything but the picture: this
// takes every order to draw, and draws nothing. Where WebGL works, it stays out of the way.
(() => {
  const real = HTMLCanvasElement.prototype.getContext;
  const probe = real.call(document.createElement('canvas'), 'webgl2');
  window.drawn = !!(probe && !probe.isContextLost() && probe.getShaderPrecisionFormat(probe.VERTEX_SHADER, probe.HIGH_FLOAT));
  if (window.drawn) return;
  const GL = WebGL2RenderingContext;
  const answers = {
    getContextAttributes: () => ({ alpha: true, depth: true, stencil: false, antialias: true, premultipliedAlpha: true }),
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getShaderParameter: () => true,
    getProgramParameter: (_, what) => (what === GL.LINK_STATUS ? true : 0),
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getAttribLocation: () => -1,
    getUniformLocation: () => null,
    getUniformBlockIndex: () => 0,
    checkFramebufferStatus: () => GL.FRAMEBUFFER_COMPLETE,
    isContextLost: () => false,
    getError: () => 0,
    clientWaitSync: () => GL.ALREADY_SIGNALED,
  };
  HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
    if (kind !== 'webgl2') return real.call(this, kind, ...more);
    const canvas = this;
    return (this.noGraphics ||= new Proxy({}, {
      get(_, name) {
        if (name === 'canvas') return canvas;
        if (name === 'drawingBufferWidth') return canvas.width;
        if (name === 'drawingBufferHeight') return canvas.height;
        if (name === 'getParameter')
          return (what) =>
            what === GL.VERSION ? 'WebGL 2.0' : what === GL.SHADING_LANGUAGE_VERSION ? 'WebGL GLSL ES 3.00' : what === GL.VIEWPORT || what === GL.SCISSOR_BOX ? new Int32Array([0, 0, canvas.width, canvas.height]) : 4096;
        if (answers[name]) return answers[name];
        if (typeof name === 'string' && /^[A-Z][A-Z0-9_]*$/.test(name)) return GL[name];
        if (/^create/.test(name)) return () => ({});
        return () => undefined;
      },
      set: () => true,
    }));
  };
})();
