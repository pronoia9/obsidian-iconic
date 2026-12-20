// A valid pattern can still take a long time to run on a note. Test it off the
// UI thread, sending only data to this fixed worker. Never execute formula text.
const WORKER = 'onmessage = ({data}) => postMessage(data.pattern.test(data.text));';

export default class RegexWorker {
	private worker?: Worker;
	private readonly interrupted = new WeakSet<RegExp>();
	private tail = Promise.resolve();
	private cancel?: () => void;
	private closed = false;

	test(text: string, pattern: RegExp): Promise<boolean> {
		// Serialize requests so a timeout discards only the active test.
		const result = this.tail.then(() => this.run(text, pattern));
		this.tail = result.then(() => {}, () => {});
		return result;
	}

	private run(text: string, pattern: RegExp): Promise<boolean> {
		if (this.closed) throw new Error('Formula editor closed');
		if (this.interrupted.has(pattern)) throw new Error('Regex already interrupted');
		if (!this.worker) {
			const url = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }));
			try { this.worker = new Worker(url); }
			finally { URL.revokeObjectURL(url); }
		}
		const worker = this.worker;
		return new Promise<boolean>((resolve, reject) => {
			const finish = (value?: boolean) => {
				window.clearTimeout(timer);
				worker.onmessage = worker.onerror = null;
				this.cancel = undefined;
				if (typeof value === 'boolean') resolve(value);
				else {
					this.interrupted.add(pattern);
					worker.terminate();
					this.worker = undefined;
					reject(new Error('Regex interrupted'));
				}
			};
			this.cancel = () => finish();
			const timer = window.setTimeout(this.cancel, 500);
			worker.onmessage = event => finish(event.data);
			worker.onerror = this.cancel;
			worker.postMessage({ text, pattern });
		});
	}

	destroy(): void {
		this.closed = true;
		this.cancel?.();
		this.worker?.terminate();
	}
}
