public class MyBundler implements IBundler {
    public boolean tryBundle(String outputDir, BundlerOptions options) {
        System.out.println(options.getWorkingDirectory());
        return true;
    }
}