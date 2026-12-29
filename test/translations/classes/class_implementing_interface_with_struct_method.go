type myBundler struct {
}

func (this *myBundler) tryBundle(outputDir *string, options bundlerOptions) *bool {
	fmt.Println(*options.WorkingDirectory)
	return jsii.Boolean(true)
}