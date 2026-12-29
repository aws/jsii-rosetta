type myStackProps struct {
	bucketName *string
	retentionDays *f64
	lambda *string
}

type myStack struct {
	cdk.Stack
}

func newMyStack(scope cdk.Construct, id *string, props myStackProps) *myStack {
	this := &myStack{}
	cdk.NewStack_Override(this, scope, id, props)

	fmt.Println(*props.bucketName)
	fmt.Println(*props.lambda)
	return this
}