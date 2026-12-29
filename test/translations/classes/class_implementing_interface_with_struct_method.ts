/// !hide
/// fake-from-jsii
interface IBundler {
  tryBundle(outputDir: string, options: BundlerOptions): boolean;
}
/// fake-from-jsii
interface BundlerOptions {
  readonly workingDirectory?: string;
  readonly outputType?: string;
}
/// !show

class MyBundler implements IBundler {
  public tryBundle(outputDir: string, options: BundlerOptions): boolean {
    console.log(options.workingDirectory);
    return true;
  }
}
