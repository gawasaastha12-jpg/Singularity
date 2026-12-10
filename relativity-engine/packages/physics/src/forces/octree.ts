import type { StateVector } from '../types/state';

// Preallocated Flat-Array Octree
export const MAX_OCTREE_DEPTH = 32;

export class Octree {
    public maxNodes: number;
    public nodeCount: number;
    public readonly maxDepth: number;

    public centerX: Float64Array;
    public centerY: Float64Array;
    public centerZ: Float64Array;
    public halfSize: Float64Array;

    public mass: Float64Array;
    public comX: Float64Array;
    public comY: Float64Array;
    public comZ: Float64Array;

    // child[nodeIndex * 8 + octant]
    public child: Int32Array;
    // bodyIndex[nodeIndex] holds the first body id if leaf, or -1 if internal/empty
    public bodyIndex: Int32Array;
    // leafTail[nodeIndex] holds the last body id in a leaf's linked list
    public leafTail: Int32Array;
    // bodyNext[bodyId] chains bodies sharing a leaf at maxDepth, terminated by -1
    public bodyNext: Int32Array;

    public bodiesState: StateVector | null = null;
    public bodiesMasses: number[] | null = null;

    private comStack: Int32Array;

    constructor(maxBodies: number, maxDepth: number = MAX_OCTREE_DEPTH) {
        // Safe upper bound for octree node count in typical distributions; grows on demand
        this.maxNodes = Math.max(8 * maxBodies, 1024);
        this.maxDepth = maxDepth;

        this.centerX = new Float64Array(this.maxNodes);
        this.centerY = new Float64Array(this.maxNodes);
        this.centerZ = new Float64Array(this.maxNodes);
        this.halfSize = new Float64Array(this.maxNodes);

        this.mass = new Float64Array(this.maxNodes);
        this.comX = new Float64Array(this.maxNodes);
        this.comY = new Float64Array(this.maxNodes);
        this.comZ = new Float64Array(this.maxNodes);

        this.child = new Int32Array(this.maxNodes * 8);
        this.bodyIndex = new Int32Array(this.maxNodes);
        this.leafTail = new Int32Array(this.maxNodes);
        this.bodyNext = new Int32Array(Math.max(maxBodies, 1));
        this.comStack = new Int32Array(this.maxNodes * 2);

        this.nodeCount = 0;
    }

    public build(state: StateVector, masses: number[]): void {
        this.nodeCount = 0;
        const bodyCount = masses.length;
        this.bodiesState = state;
        this.bodiesMasses = masses;
        if (bodyCount === 0) return;

        if (bodyCount > this.bodyNext.length) {
            this.bodyNext = new Int32Array(bodyCount);
        }
        this.bodyNext.fill(-1, 0, bodyCount);

        // 1) Find bounds
        let minX = state[0], maxX = state[0];
        let minY = state[1], maxY = state[1];
        let minZ = 0, maxZ = 0;

        for (let i = 1; i < bodyCount; i++) {
            const ix = i * 4;
            const x = state[ix];
            const y = state[ix + 1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }

        const dx = maxX - minX;
        const dy = maxY - minY;
        const dz = maxZ - minZ;
        const maxSpan = Math.max(dx, dy, dz);
        const halfSize = maxSpan * 0.5;

        const centerX = minX + halfSize;
        const centerY = minY + halfSize;
        const centerZ = minZ + halfSize;

        // Allocate root
        this.allocNode(centerX, centerY, centerZ, halfSize);

        // Strict insertion order
        for (let i = 0; i < bodyCount; i++) {
            this.insert(i, state);
        }

        // Compute COM iteratively (post-order traversal)
        this.computeCOM(state, masses);
    }

    private growNodes(): void {
        const nextMax = this.maxNodes * 2;
        const growF64 = (src: Float64Array) => {
            const dst = new Float64Array(nextMax);
            dst.set(src);
            return dst;
        };
        const growI32 = (src: Int32Array, scale: number = 1) => {
            const dst = new Int32Array(nextMax * scale);
            dst.set(src);
            return dst;
        };

        this.centerX = growF64(this.centerX);
        this.centerY = growF64(this.centerY);
        this.centerZ = growF64(this.centerZ);
        this.halfSize = growF64(this.halfSize);
        this.mass = growF64(this.mass);
        this.comX = growF64(this.comX);
        this.comY = growF64(this.comY);
        this.comZ = growF64(this.comZ);
        this.child = growI32(this.child, 8);
        this.bodyIndex = growI32(this.bodyIndex);
        this.leafTail = growI32(this.leafTail);
        this.comStack = growI32(this.comStack, 2);
        this.maxNodes = nextMax;
    }

    private allocNode(cx: number, cy: number, cz: number, hs: number): number {
        if (this.nodeCount >= this.maxNodes) {
            this.growNodes();
        }

        const idx = this.nodeCount++;
        this.centerX[idx] = cx;
        this.centerY[idx] = cy;
        this.centerZ[idx] = cz;
        this.halfSize[idx] = hs;

        this.mass[idx] = 0;
        this.comX[idx] = 0;
        this.comY[idx] = 0;
        this.comZ[idx] = 0;
        this.bodyIndex[idx] = -1;
        this.leafTail[idx] = -1;

        const cBase = idx * 8;
        for (let i = 0; i < 8; i++) {
            this.child[cBase + i] = -1;
        }

        return idx;
    }

    private getOctant(nodeIdx: number, x: number, y: number, z: number): number {
        let octant = 0;
        if (x >= this.centerX[nodeIdx]) octant |= 1;
        if (y >= this.centerY[nodeIdx]) octant |= 2;
        if (z >= this.centerZ[nodeIdx]) octant |= 4;
        return octant;
    }

    private insert(bodyId: number, state: StateVector): void {
        const ix = bodyId * 4;
        const bx = state[ix];
        const by = state[ix + 1];
        const bz = 0; // State is 2D in this engine (x, y, vx, vy)

        let currNode = 0;
        let depth = 0;

        // Iterative descent
        while (true) {
            const occupyingBody = this.bodyIndex[currNode];

            if (occupyingBody === -1) {
                // Determine if this is a leaf without bodies or internal node
                let isInternal = false;
                const cBase = currNode * 8;
                for (let i = 0; i < 8; i++) {
                    if (this.child[cBase + i] !== -1) {
                        isInternal = true;
                        break;
                    }
                }

                if (!isInternal) {
                    // Empty leaf, place body here
                    this.bodyIndex[currNode] = bodyId;
                    this.leafTail[currNode] = bodyId;
                    this.bodyNext[bodyId] = -1;
                    return;
                } else {
                    // Internal node, descend
                    const octant = this.getOctant(currNode, bx, by, bz);
                    if (this.child[cBase + octant] === -1) {
                        const hs = this.halfSize[currNode] * 0.5;
                        const ncx = this.centerX[currNode] + (octant & 1 ? hs : -hs);
                        const ncy = this.centerY[currNode] + (octant & 2 ? hs : -hs);
                        const ncz = this.centerZ[currNode] + (octant & 4 ? hs : -hs);

                        this.child[cBase + octant] = this.allocNode(ncx, ncy, ncz, hs);
                    }
                    currNode = this.child[cBase + octant];
                    depth++;
                }
            } else {
                const hs = this.halfSize[currNode] * 0.5;
                if (depth >= this.maxDepth || hs === 0) {
                    // Maximum depth or zero-width cell: append body to shared leaf
                    const tail = this.leafTail[currNode];
                    this.bodyNext[tail] = bodyId;
                    this.leafTail[currNode] = bodyId;
                    this.bodyNext[bodyId] = -1;
                    return;
                }

                // Occupied single-body leaf node - split and push existing body down
                const exBody = occupyingBody;
                this.bodyIndex[currNode] = -1; // Node becomes internal
                this.leafTail[currNode] = -1;

                const exX = state[exBody * 4];
                const exY = state[exBody * 4 + 1];
                const exZ = 0;

                const exOctant = this.getOctant(currNode, exX, exY, exZ);
                const cBase = currNode * 8;

                const eNcX = this.centerX[currNode] + (exOctant & 1 ? hs : -hs);
                const eNcY = this.centerY[currNode] + (exOctant & 2 ? hs : -hs);
                const eNcZ = this.centerZ[currNode] + (exOctant & 4 ? hs : -hs);

                const newExNode = this.allocNode(eNcX, eNcY, eNcZ, hs);
                this.child[cBase + exOctant] = newExNode;
                this.bodyIndex[newExNode] = exBody;
                this.leafTail[newExNode] = exBody;
                this.bodyNext[exBody] = -1;

                // Re-evaluate the newly internal node for the new body
            }
        }
    }

    private computeCOM(state: StateVector, masses: number[]): void {
        const needed = this.nodeCount * 2;
        if (this.comStack.length < needed) {
            this.comStack = new Int32Array(needed);
        }
        const stack = this.comStack;
        let top = 0;

        // Push root initialized with phase 0 (visiting)
        stack[top++] = 0; // nodeIdx
        stack[top++] = 0; // phase

        while (top > 0) {
            const phase = stack[--top];
            const n = stack[--top];

            if (phase === 0) {
                // Pre-process: push self as phase 1 (compute), then push children
                stack[top++] = n;
                stack[top++] = 1;

                const cBase = n * 8;
                for (let i = 0; i < 8; i++) {
                    const childIdx = this.child[cBase + i];
                    if (childIdx !== -1) {
                        stack[top++] = childIdx;
                        stack[top++] = 0;
                    }
                }
            } else {
                // Post-process: children already computed
                const bodyId = this.bodyIndex[n];

                if (bodyId !== -1) {
                    // Leaf node (may contain multiple bodies at maxDepth)
                    let tm = 0;
                    let tx = 0;
                    let ty = 0;
                    let b = bodyId;
                    while (b !== -1) {
                        const m = masses[b];
                        const ix = b * 4;
                        tm += m;
                        tx += state[ix] * m;
                        ty += state[ix + 1] * m;
                        b = this.bodyNext[b];
                    }

                    this.mass[n] = tm;
                    if (tm > 0) {
                        this.comX[n] = tx / tm;
                        this.comY[n] = ty / tm;
                        this.comZ[n] = 0;
                    }
                } else {
                    // Internal node, sum from children
                    let tm = 0;
                    let tx = 0;
                    let ty = 0;
                    let tz = 0;

                    const cBase = n * 8;
                    for (let i = 0; i < 8; i++) { // Strict 0-7 loop order
                        const childIdx = this.child[cBase + i];
                        if (childIdx !== -1) {
                            const cm = this.mass[childIdx];
                            tm += cm;
                            tx += this.comX[childIdx] * cm;
                            ty += this.comY[childIdx] * cm;
                            tz += this.comZ[childIdx] * cm;
                        }
                    }

                    this.mass[n] = tm;
                    if (tm > 0) {
                        this.comX[n] = tx / tm;
                        this.comY[n] = ty / tm;
                        this.comZ[n] = tz / tm;
                    }
                }
            }
        }
    }

    public exportBoundingBoxes(maxDepth: number, maxBoxes: number): Float32Array {
        // We will output [cx, cy, cz, halfSize] for each node up to maxBoxes
        if (this.nodeCount === 0) return new Float32Array(0);

        const out = new Float32Array(maxBoxes * 4);
        let outIdx = 0;

        // Queue for BFS: [nodeIdx, depth]
        // Safe max size: bounding to maxNodes
        const queue = new Int32Array(this.nodeCount * 2);
        let head = 0;
        let tail = 0;

        queue[tail++] = 0; // Root nodeIdx
        queue[tail++] = 0; // Root depth

        while (head < tail && outIdx < maxBoxes * 4) {
            const n = queue[head++];
            const depth = queue[head++];

            out[outIdx++] = this.centerX[n];
            out[outIdx++] = this.centerY[n];
            out[outIdx++] = this.centerZ[n];
            out[outIdx++] = this.halfSize[n];

            if (depth < maxDepth) {
                const cBase = n * 8;
                for (let i = 0; i < 8; i++) {
                    const childIdx = this.child[cBase + i];
                    if (childIdx !== -1) {
                        queue[tail++] = childIdx;
                        queue[tail++] = depth + 1;
                    }
                }
            }
        }

        // Return precisely sliced array
        return out.slice(0, outIdx);
    }
}
