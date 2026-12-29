class MyBundler : IBundler
{
    public boolean TryBundle(string outputDir, BundlerOptions options)
    {
        Console.WriteLine(options.WorkingDirectory);
        return true;
    }
}